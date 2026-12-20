import { relative } from 'node:path';

export default async function * reporter(source) {
  const timings = new Map();

  for await (const event of source) {
    if (event.type !== 'test:summary' || !event.data?.file) {
      continue;
    }

    const file = relative(process.cwd(), event.data.file).replaceAll('\\', '/');
    timings.set(file, (timings.get(file) ?? 0) + (event.data.duration_ms ?? 0));
  }

  process.stdout.write('FILE_TIMINGS_BEGIN\n');
  for (const [file, duration] of [...timings].sort((left, right) => right[1] - left[1])) {
    process.stdout.write(`${duration.toFixed(3)}\t${file}\n`);
  }
  process.stdout.write('FILE_TIMINGS_END\n');
}
