// ZIP is award-time input. Preserve leading zeros; never infer from city or state.
export function validAwardPostal(value) {
  return typeof value === 'string' && /^[0-9]{5}(?:-[0-9]{4})?$/.test(value.trim());
}
