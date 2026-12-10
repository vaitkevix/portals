/* Maršruta secības optimizācija pēc braukšanas laikiem pa ceļiem (OSRM matrica T[i][j] sekundēs).
 * ≤8 punkti — pilna pārlase; vairāk — tuvākais kaimiņš no katra sākuma + 2-opt. Sākuma punkts nav fiksēts (brauciens sākas tur, kur izdevīgāk). */
export function solve(T) {
  const n = T.length, cost = (p) => { let c = 0; for (let i = 0; i + 1 < p.length; i++) c += T[p[i]][p[i + 1]] || 0; return c; };
  let best = [...Array(n).keys()], bc = cost(best); const before = bc;
  if (n <= 8) { const perm = (a, k) => { if (k === n) { const c = cost(a); if (c < bc) { bc = c; best = a.slice(); } return; } for (let i = k; i < n; i++) { [a[k], a[i]] = [a[i], a[k]]; perm(a, k + 1); [a[k], a[i]] = [a[i], a[k]]; } }; perm(best.slice(), 0); }
  else for (let s0 = 0; s0 < n; s0++) {
    const left = new Set([...Array(n).keys()]); left.delete(s0); const p = [s0];
    while (left.size) { const l = p[p.length - 1]; let m = -1; left.forEach(x => { if (m < 0 || T[l][x] < T[l][m]) m = x; }); p.push(m); left.delete(m); }
    let imp = true; while (imp) { imp = false; for (let i = 0; i < n - 1; i++) for (let k = i + 1; k < n; k++) { const q = p.slice(0, i).concat(p.slice(i, k + 1).reverse(), p.slice(k + 1)); if (cost(q) + 1 < cost(p)) { p.splice(0, n, ...q); imp = true; } } }
    const c = cost(p); if (c < bc) { bc = c; best = p.slice(); }
  }
  return { order: best, before, after: bc };
}
