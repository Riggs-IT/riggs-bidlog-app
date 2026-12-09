"""Shared authenticated PDF response, for already authorized and verified file bytes.

This is a response helper, not an authorization or storage service. Callers must
resolve the exact document through their own domain read and receipt checks.
"""
from typing import Literal
from urllib.parse import quote
from fastapi import Response

PdfDisposition = Literal['attachment', 'inline']
MAX_PDF = 20 * 1024 * 1024


def filename(value):
    if not isinstance(value,str) or not 5<=len(value)<=180 or not value.lower().endswith('.pdf') or value.strip()!=value or '..' in value or any(c in value for c in '/\\:*?"<>|') or any(ord(c)<32 or ord(c)==127 for c in value):
        raise ValueError('invalid filename')
    return value


def pdf_response(data: bytes, name: str, disposition: PdfDisposition = 'attachment') -> Response:
    """Keep download as the default; native browser view is an explicit GET option."""
    if disposition not in ('attachment', 'inline'):
        raise ValueError('invalid PDF disposition')
    if (not isinstance(data, bytes) or not 0 < len(data) <= MAX_PDF
            or not data.startswith(b'%PDF-') or b'%%EOF' not in data[-2048:]):
        raise ValueError('invalid PDF bytes')
    encoded_name = quote(filename(name), safe='')
    return Response(data, media_type='application/pdf', headers={
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Disposition': f'{disposition}; filename="supplier-contract.pdf"; filename*=UTF-8\'\'{encoded_name}',
    })
