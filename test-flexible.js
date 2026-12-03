const { calculateFlexiblePrice } = require('./src/lib/flexible');

const tests = [10, 50, 99, 100, 150, 250, 500, 1000, 5000];
console.log('Testing Flexible Pricing Formula:');
for (const t of tests) {
  const res = calculateFlexiblePrice(t);
  console.log(`${t} Robux -> Total: Rp ${Number(res.total).toLocaleString('id-ID')} (Full: ${res.fullHundred}x147 = ${res.fullHundredCost}, Rem: ${res.remainder}x155 = ${res.remainderCost})`);
}
