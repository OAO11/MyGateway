type ScheduleFrame = (callback: FrameRequestCallback) => number;
type CancelFrame = (handle: number) => void;

export function createPointerRenderGate(
  render: () => void,
  scheduleFrame: ScheduleFrame = (callback) => requestAnimationFrame(callback),
  cancelFrame: CancelFrame = (handle) => cancelAnimationFrame(handle),
) {
  const activePointers = new Set<number>();
  let pending = false;
  let frame: number | null = null;

  function flush() {
    frame = null;
    if (activePointers.size || !pending) return;
    pending = false;
    render();
  }

  function scheduleFlush() {
    if (!pending || activePointers.size || frame !== null) return;
    frame = scheduleFrame(flush);
  }

  return {
    request() {
      if (activePointers.size || frame !== null) {
        pending = true;
        return;
      }
      render();
    },
    pointerDown(pointerId: number) {
      if (frame !== null) {
        cancelFrame(frame);
        frame = null;
      }
      activePointers.add(pointerId);
    },
    pointerUp(pointerId: number) {
      activePointers.delete(pointerId);
      scheduleFlush();
    },
    cancelAll() {
      activePointers.clear();
      scheduleFlush();
    },
  };
}
