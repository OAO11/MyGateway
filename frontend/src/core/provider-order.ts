// Move against the full order so filtered-out providers are never lost.
export function moveProvider(order: string[], from: string, target: string, after: boolean): string[] {
 if (from === target || !order.includes(from) || !order.includes(target)) return [...order];
 const next = order.filter(id => id !== from);
 next.splice(next.indexOf(target) + (after ? 1 : 0), 0, from);
 return next;
}
