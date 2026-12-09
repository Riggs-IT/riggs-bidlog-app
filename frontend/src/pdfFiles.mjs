// Presentation-only. Domain readers must authorize and construct the download URL.
// No Dropbox/Cognito URLs, query injection, fragments, or encoded path traversal.
export function pdfFileActions(downloadHref) {
  if (typeof downloadHref !== 'string' || downloadHref.length > 2048 || !downloadHref.endsWith('/download') ||
      !/^\/api\/(?:[A-Za-z0-9_-]+\/)+download$/.test(downloadHref)) return null;
  return {viewHref: `${downloadHref}?disposition=inline`, downloadHref};
}
