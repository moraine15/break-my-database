import 'node:fs';
import '../lab/draw';

new Date();
performance.now();
setTimeout(() => undefined, 0);
Math.random();
Math.sin(1);
Math.pow(2, 3);
crypto.randomUUID();
console.log(1);
void fetch('/');

async function later(): Promise<void> {}

for (const key in {}) {
  void key;
}

try {
  void later;
} catch {
  void 0;
}
