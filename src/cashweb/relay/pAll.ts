export async function pAll<A, R>(
  queue: A[],
  func: (arg: A) => Promise<R>,
  concurrency = 5,
) {
  if (!Number.isInteger(concurrency) || concurrency <= 0) {
    throw new RangeError('Concurrency must be a finite positive integer')
  }
  // Snapshot item selection; mutations of queue do not change this batch.
  const items = queue.slice()
  let index = 0
  const results: R[] = []
  let failed = false
  let failure: unknown

  // Run a pseudo-thread
  const execThread = async () => {
    while (!failed && index < items.length) {
      const curIndex = index++
      // Use of `curIndex` is important because `index` may change after await is resolved
      try {
        results[curIndex] = await func(items[curIndex])
      } catch (error) {
        if (!failed) {
          failed = true
          failure = error
        }
      }
    }
  }

  // Start threads
  const threads = []
  for (let thread = 0; thread < Math.min(concurrency, items.length); thread++) {
    threads.push(execThread())
  }
  await Promise.all(threads)
  if (failed) {
    throw failure
  }
  return results
}
