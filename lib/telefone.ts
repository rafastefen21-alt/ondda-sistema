/** O mesmo celular brasileiro com e sem o nono dígito (a Meta usa os dois formatos). */
export function variantesTelefone(phone: string): string[] {
  const m = phone.match(/^55(\d{2})(9?)(\d{8})$/);
  if (!m) return [phone];
  return [...new Set([phone, `55${m[1]}9${m[3]}`, `55${m[1]}${m[3]}`])];
}
