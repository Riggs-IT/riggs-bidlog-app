import unittest
from backend.app.pdf_delivery import pdf_response, MAX_PDF

PDF=b'%PDF-1.7\n%%EOF\n'

class Tests(unittest.TestCase):
    def test_response_headers_and_original_bytes(self):
        for mode in ('inline','attachment'):
            response=pdf_response(PDF,'café.pdf',mode)
            self.assertEqual(response.body,PDF)
            self.assertEqual(response.headers['content-type'],'application/pdf')
            self.assertEqual(response.headers['content-length'],str(len(PDF)))
            self.assertEqual(response.headers['cache-control'],'private, no-store')
            self.assertEqual(response.headers['x-content-type-options'],'nosniff')
            self.assertEqual(response.headers['content-disposition'],mode+'; filename="supplier-contract.pdf"; filename*=UTF-8\'\'caf%C3%A9.pdf')
    def test_default_keeps_download(self):
        self.assertTrue(pdf_response(PDF,'a.pdf').headers['content-disposition'].startswith('attachment;'))
    def test_invalid_content_or_filename_or_disposition(self):
        for value in (b'',b'<html>login</html>',b'%PDF-1.7 without EOF',b'%PDF-1.7'+b' '*MAX_PDF+b'%%EOF'):
            with self.assertRaises(ValueError):pdf_response(value,'a.pdf','inline')
        for name in ('../a.pdf','a\r\n.pdf','a.exe',' a.pdf'):
            with self.assertRaises(ValueError):pdf_response(PDF,name,'inline')
        with self.assertRaises(ValueError):pdf_response(PDF,'a.pdf','inline; evil')
