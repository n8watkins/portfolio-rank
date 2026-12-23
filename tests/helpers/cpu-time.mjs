// The processor time this process has used, in ms, for tests that work on a
// large or hostile input stays fast. The clock also counts the time spent
// waiting for a turn, so on a busy machine a clock limit fails for nothing.
export function cpuTimer() {
  const before = process.cpuUsage();
  return () => {
    const used = process.cpuUsage(before);
    return (used.user + used.system) / 1000;
  };
}
