/**
 * Scroll the phone's inner scroll area (.rc-scroll in Layout) back to the
 * top. The wallet shell is a fixed-height phone, so the browser window
 * never scrolls; a route or step change that leaves the old scrollTop in
 * place lands the next screen mid-page. Call this on every step change
 * inside SetupGate (intro -> network -> form, create <-> recover).
 */
export function scrollPhoneToTop() {
  const el = document.querySelector('.rc-scroll');
  if (el) el.scrollTo({ top: 0 });
}
