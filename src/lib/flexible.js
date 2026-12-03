const MIN_ROBUX = Number(process.env.MIN_ROBUX || 10);
const MAX_ROBUX = Number(process.env.MAX_ROBUX || 100000);
const RATE_FULL_100 = 147;
const RATE_REMAINDER = 155;

const calculateFlexiblePrice = (robuxAmountInput) => {
  const N = Math.floor(Number(robuxAmountInput));

  if (!Number.isFinite(N) || N < MIN_ROBUX || N > MAX_ROBUX) {
    throw new Error(`Jumlah Robux harus antara ${MIN_ROBUX} dan ${MAX_ROBUX.toLocaleString('id-ID')}`);
  }

  const fullHundredCount = Math.floor(N / 100);
  const fullHundred = fullHundredCount * 100;
  const remainder = N % 100;

  const fullHundredCost = BigInt(fullHundred) * BigInt(RATE_FULL_100);
  const remainderCost = BigInt(remainder) * BigInt(RATE_REMAINDER);
  const total = fullHundredCost + remainderCost;

  return {
    robuxAmount: N,
    full: fullHundred,
    fullHundred,
    fullHundredRate: RATE_FULL_100,
    fullHundredCost,
    remainder,
    remainderRate: RATE_REMAINDER,
    remainderCost,
    total,
    minRobux: MIN_ROBUX,
    maxRobux: MAX_ROBUX
  };
};

module.exports = {
  calculateFlexiblePrice,
  MIN_ROBUX,
  MAX_ROBUX,
  RATE_FULL_100,
  RATE_REMAINDER
};
