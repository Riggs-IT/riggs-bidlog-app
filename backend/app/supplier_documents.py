"""Same-origin BFF for N5 pending supplier originals, no provider IDs or credentials."""
from __future__ import annotations
import base64
import binascii
from threading import BoundedSemaphore
from uuid import UUID
import httpx
from fastapi import Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool
from .auth import CurrentUser
from .project_setup_reviewers import active_project_editor
from .project_setup_authoring import _same_origin_write, _respond
from . import data_api
from .pdf_delivery import MAX_PDF, PdfDisposition, filename, pdf_response

CATEGORIES=frozenset(('primaryConcreteFiles','secondaryConcreteFiles','primaryAggregateFiles','secondaryAggregateFiles','rebarFiles','siteworkFiles','patchingFiles'))
PILOT=UUID('b83c8aa6-558b-545e-8bf8-7779236745f8')
SLOTS=BoundedSemaphore(2)
STATUS_CODES={403:{'project_setup_forbidden'},404:{'project_setup_not_found'},409:{'supplier_document_review_required','project_setup_conflict'},422:{'supplier_document_invalid_request','supplier_document_invalid_pdf','project_setup_invalid_request'},413:{'supplier_document_size_limit'},415:{'supplier_document_pdf_required'},411:{'supplier_document_length_required'},503:{'supplier_document_disabled','supplier_document_busy','supplier_document_unavailable','project_setup_writes_disabled'}}




def accepted_filename(requested,actual):
    try:
        filename(requested);filename(actual)
        return actual==requested or any(actual==requested[:-4][:173]+f'_{n:02d}'+requested[-4:] for n in range(1,100))
    except ValueError:return False


def decode_name(raw):
    try:
        if not isinstance(raw,str) or not 0<len(raw)<=1024 or '=' in raw:raise ValueError()
        data=base64.b64decode(raw+'='*(-len(raw)%4),altchars=b'-_',validate=True)
        if base64.urlsafe_b64encode(data).decode().rstrip('=')!=raw:raise ValueError()
        return filename(data.decode('utf-8',errors='strict'))
    except (ValueError,TypeError,UnicodeError,binascii.Error):raise ValueError('invalid filename') from None


def scope(sid,op=None):
    if not isinstance(sid,UUID) or not sid.int or sid==PILOT or (op is not None and (not isinstance(op,UUID) or not op.int)):
        raise HTTPException(404,'project_setup_not_found')


def numbered_scope(job,op=None):
    if type(job) is not int or not 0<job<=2147483647 or job in (24,2147005027) or (op is not None and (not isinstance(op,UUID) or not op.int)):
        raise HTTPException(404,'project_setup_not_found')


def path(sid):
    if type(sid) is int:
        numbered_scope(sid)
        return f'/v1/project-setups/jis/numbered/{sid}/supplier-documents'
    return f'/v1/project-setups/jis/{sid}/supplier-documents'


def read_scope(sid,op=None):
    if type(sid) is int:numbered_scope(sid,op)
    else:scope(sid,op)


def subject(sid):
    return {'jobListId':sid} if type(sid) is int else {'setupId':str(sid)}


def response_failure(r):
    if r.status_code==200:return
    code=data_api._detail(r)
    if code in STATUS_CODES.get(r.status_code,set()):raise data_api.DataAPIRequestRejected(r.status_code,code)
    data_api._raise_common_failure(r,operation='Supplier documents')
    raise data_api.DataAPIInvalidResponse('Invalid supplier response')


def safe_metadata(row):
    try:
        if not isinstance(row,dict) or set(row)!={'operationId','category','name','size','state','downloadAvailable','legacyProjection'}:raise ValueError()
        op=UUID(row['operationId']);state=row['state']
        if not op.int or str(op)!=row['operationId'] or row['category'] not in CATEGORIES or type(row['size']) is not int or not 0<row['size']<=MAX_PDF or state not in ('ARMED','OBSERVED','REVIEW','VERIFIED') or row['downloadAvailable'] is not (state=='VERIFIED') or row['legacyProjection']!='NOT_CERTIFIED':raise ValueError()
        filename(row['name'])
        return row
    except (KeyError,ValueError,TypeError,AttributeError):raise data_api.DataAPIInvalidResponse('Invalid supplier metadata') from None


def supplier_request(sid,actor,*,op=None,category=None,name=None,data=None):
    is_upload=data is not None
    read_scope(sid,op)
    if type(actor) is not int or actor<=0:raise data_api.DataAPIRequestRejected(422,'project_setup_invalid_request')
    if is_upload and (op is None or category not in CATEGORIES or not 0<len(data)<=MAX_PDF):raise data_api.DataAPIRequestRejected(422,'supplier_document_invalid_request')
    headers=data_api._request_headers(include_service_auth=True,actor_eid=actor)
    args={}
    endpoint=path(sid)
    if is_upload:
        headers.update({'Content-Type':'application/pdf','X-Riggs-Document-Name':base64.urlsafe_b64encode(filename(name).encode()).decode().rstrip('=')})
        endpoint+=f'/{category}/{op}'
        args={'content':data,'timeout':httpx.Timeout(90,connect=5)}
    try:
        r=data_api._get_http_client().request('POST' if is_upload else 'GET',endpoint,headers=headers,**args)
        response_failure(r)
        body=data_api._json_object(r,operation='Supplier documents')
        if any(body.get(k)!=v for k,v in subject(sid).items()):raise data_api.DataAPIInvalidResponse('Invalid supplier scope')
        if is_upload:
            row=safe_metadata(body.get('document'))
            if row['operationId']!=str(op) or row['category']!=category or not accepted_filename(name,row['name']) or row['size']!=len(data):raise data_api.DataAPIInvalidResponse('Invalid supplier receipt')
            return {**subject(sid),'document':row}
        rows=body.get('documents')
        if not isinstance(rows,list) or len(rows)>1000:raise data_api.DataAPIInvalidResponse('Invalid supplier list')
        rows=[safe_metadata(row) for row in rows]
        if len({r['operationId'] for r in rows})!=len(rows):raise data_api.DataAPIInvalidResponse('Duplicate supplier receipt')
        return {**subject(sid),'documents':rows}
    except httpx.HTTPError:raise data_api.DataAPIUnavailable('Supplier request unverified; do not retry an uncertain upload') from None


def supplier_cancel(sid,actor,op):
    read_scope(sid,op)
    if type(actor) is not int or actor<=0:raise data_api.DataAPIRequestRejected(422,'project_setup_invalid_request')
    headers=data_api._request_headers(include_service_auth=True,actor_eid=actor)
    try:
        r=data_api._get_http_client().request('POST',path(sid)+f'/{op}/cancel',headers=headers,json={})
        response_failure(r);body=data_api._json_object(r,operation='Supplier cancellation')
        if body!={**subject(sid),'operationId':str(op),'result':body.get('result')} or body.get('result') not in ('CANCELLED','TOO_LATE'):
            raise data_api.DataAPIInvalidResponse('Invalid cancellation receipt')
        return body
    except httpx.HTTPError:raise data_api.DataAPIUnavailable('Supplier cancellation unverified') from None


def supplier_download(sid,actor,op):
    read_scope(sid,op)
    if type(actor) is not int or actor<=0:raise data_api.DataAPIRequestRejected(422,'project_setup_invalid_request')
    headers=data_api._request_headers(include_service_auth=True,actor_eid=actor)
    return verified_pdf_download(path(sid)+f'/{op}/download',headers)


def verified_pdf_download(endpoint,headers,*,accounting=False):
    headers={**headers,'Accept':'application/pdf','Accept-Encoding':'identity'}
    try:
        with data_api._get_http_client().stream('GET',endpoint,headers=headers,timeout=httpx.Timeout(90,connect=5)) as r:
            if r.status_code!=200:
                # Bounded error body; never relay arbitrary provider/edge content.
                buf=bytearray()
                for chunk in r.iter_bytes():
                    if len(buf)+len(chunk)>8192:raise data_api.DataAPIInvalidResponse('Supplier error response too large')
                    buf.extend(chunk)
                if accounting and r.status_code in (403,404,409,422):
                    raise data_api.DataAPIRequestRejected(r.status_code,"accounting_document_request_rejected")
                response_failure(httpx.Response(r.status_code,headers=r.headers,content=bytes(buf)))
            if r.headers.get('Content-Type','').lower().strip()!='application/pdf' or r.headers.get('Content-Encoding','identity').lower()!='identity':raise ValueError()
            size=int(r.headers.get('Content-Length',''))
            if not 0<size<=MAX_PDF:raise ValueError()
            name=decode_name(r.headers.get('X-Riggs-Document-Name'));buf=bytearray()
            for chunk in r.iter_bytes():
                if len(buf)+len(chunk)>size:raise ValueError()
                buf.extend(chunk)
            if len(buf)!=size or not buf.startswith(b'%PDF-') or b'%%EOF' not in buf[-2048:]:raise ValueError()
            return bytes(buf),name
    except httpx.HTTPError:raise data_api.DataAPIUnavailable('Supplier download unavailable') from None
    except (ValueError,TypeError):raise data_api.DataAPIInvalidResponse('Invalid supplier download') from None


async def bounded_pdf(request):
    if request.headers.get('content-encoding','identity').lower()!='identity':raise HTTPException(415,'supplier_document_pdf_required')
    try: length=int(request.headers.get('content-length',''))
    except (ValueError,TypeError):raise HTTPException(411,'supplier_document_length_required') from None
    if not 0<length<=MAX_PDF:raise HTTPException(413,'supplier_document_size_limit')
    buf=bytearray()
    async for chunk in request.stream():
        if len(buf)+len(chunk)>length:raise HTTPException(413,'supplier_document_size_limit')
        buf.extend(chunk)
    if len(buf)!=length or not buf.startswith(b'%PDF-') or b'%%EOF' not in buf[-2048:]:raise HTTPException(422,'supplier_document_invalid_pdf')
    return bytes(buf)


def register_supplier_routes(router):
    @router.get('/{setup_id}/supplier-documents')
    def listing(setup_id:UUID,user:CurrentUser=Depends(active_project_editor)):
        scope(setup_id)
        return _respond(lambda:supplier_request(setup_id,user.eid))

    @router.post('/{setup_id}/supplier-documents/{operation_id}/cancel')
    def cancel(setup_id:UUID,operation_id:UUID,request:Request,user:CurrentUser=Depends(active_project_editor)):
        _same_origin_write(request,'application/json');scope(setup_id,operation_id)
        return _respond(lambda:supplier_cancel(setup_id,user.eid,operation_id))

    @router.post('/{setup_id}/supplier-documents/{category}/{operation_id}')
    async def upload(setup_id:UUID,category:str,operation_id:UUID,request:Request,user:CurrentUser=Depends(active_project_editor)):
        _same_origin_write(request,'application/pdf');scope(setup_id,operation_id)
        if category not in CATEGORIES:raise HTTPException(422,'supplier_document_invalid_request')
        try:name=decode_name(request.headers.get('X-Riggs-Document-Name'))
        except ValueError:raise HTTPException(422,'supplier_document_invalid_request') from None
        if not SLOTS.acquire(blocking=False):raise HTTPException(503,'supplier_document_busy')
        try:
            data=await bounded_pdf(request)
            return await run_in_threadpool(_respond,lambda:supplier_request(setup_id,user.eid,op=operation_id,category=category,name=name,data=data))
        finally:SLOTS.release()

    @router.get('/{setup_id}/supplier-documents/{operation_id}/download')
    def download(setup_id:UUID,operation_id:UUID,user:CurrentUser=Depends(active_project_editor),disposition:PdfDisposition='attachment'):
        scope(setup_id,operation_id)
        if not SLOTS.acquire(blocking=False):raise HTTPException(503,'supplier_document_busy')
        try:
            data,name=supplier_download(setup_id,user.eid,operation_id)
            return pdf_response(data,name,disposition)
        except data_api.DataAPIRequestRejected as exc:raise HTTPException(exc.status_code,exc.detail) from None
        except data_api.DataAPIInvalidResponse:raise HTTPException(502,'supplier_document_unavailable') from None
        except Exception:raise HTTPException(503,'supplier_document_unavailable') from None
        finally:SLOTS.release()

    @router.get('/numbered/{job_id}/supplier-documents')
    def numbered_listing(job_id:int,user:CurrentUser=Depends(active_project_editor)):
        numbered_scope(job_id)
        return _respond(lambda:supplier_request(job_id,user.eid))

    @router.get('/numbered/{job_id}/supplier-documents/{operation_id}/download')
    def numbered_download(job_id:int,operation_id:UUID,user:CurrentUser=Depends(active_project_editor),disposition:PdfDisposition='attachment'):
        numbered_scope(job_id,operation_id)
        if not SLOTS.acquire(blocking=False):raise HTTPException(503,'supplier_document_busy')
        try:
            data,name=supplier_download(job_id,user.eid,operation_id)
            return pdf_response(data,name,disposition)
        except data_api.DataAPIRequestRejected as exc:raise HTTPException(exc.status_code,exc.detail) from None
        except data_api.DataAPIInvalidResponse:raise HTTPException(502,'supplier_document_unavailable') from None
        except Exception:raise HTTPException(503,'supplier_document_unavailable') from None
        finally:SLOTS.release()

    @router.post('/numbered/{job_id}/supplier-documents/{operation_id}/cancel')
    def numbered_cancel(job_id:int,operation_id:UUID,request:Request,user:CurrentUser=Depends(active_project_editor)):
        _same_origin_write(request,'application/json');numbered_scope(job_id,operation_id)
        return _respond(lambda:supplier_cancel(job_id,user.eid,operation_id))

    @router.post('/numbered/{job_id}/supplier-documents/{category}/{operation_id}')
    async def numbered_upload(job_id:int,category:str,operation_id:UUID,request:Request,user:CurrentUser=Depends(active_project_editor)):
        _same_origin_write(request,'application/pdf');numbered_scope(job_id,operation_id)
        if category not in CATEGORIES:raise HTTPException(422,'supplier_document_invalid_request')
        try:name=decode_name(request.headers.get('X-Riggs-Document-Name'))
        except ValueError:raise HTTPException(422,'supplier_document_invalid_request') from None
        if not SLOTS.acquire(blocking=False):raise HTTPException(503,'supplier_document_busy')
        try:
            data=await bounded_pdf(request)
            return await run_in_threadpool(_respond,lambda:supplier_request(job_id,user.eid,op=operation_id,category=category,name=name,data=data))
        finally:SLOTS.release()
