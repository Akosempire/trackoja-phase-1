// "Good evening, Ada": the greeting at the top of the shop and platform homes
export function greetingForNow(name?: string, now = new Date()) {
  const hour = now.getHours();
  const time = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  return `${time}${name ? `, ${name}` : ''}`;
}
