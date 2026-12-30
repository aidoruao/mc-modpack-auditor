package framebudgetcompat.section;

import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import java.util.concurrent.locks.LockSupport;

/**
 * Bounded daemon worker pool: max(2, availableProcessors() - 4) threads, one single-slot
 * conflating AtomicReference queue per thread (a newer task overwrites an unstarted one),
 * LockSupport.parkNanos idle wait, no synchronized, no Future.get(), catch (Throwable) per task.
 */
public final class FbcWorkerPool {
    private static final int WORKERS = Math.max(2, Runtime.getRuntime().availableProcessors() - 4);
    private static final AtomicReference<Runnable>[] SLOTS = createSlots();
    private static final AtomicBoolean STARTED = new AtomicBoolean(false);

    private FbcWorkerPool() {
    }

    @SuppressWarnings("unchecked")
    private static AtomicReference<Runnable>[] createSlots() {
        AtomicReference<Runnable>[] slots = (AtomicReference<Runnable>[]) new AtomicReference[WORKERS];
        for (int i = 0; i < WORKERS; i++) {
            slots[i] = new AtomicReference<>();
        }
        return slots;
    }

    public static int workers() {
        return WORKERS;
    }

    public static void start() {
        if (!STARTED.compareAndSet(false, true)) {
            return;
        }
        for (int i = 0; i < WORKERS; i++) {
            final int lane = i;
            Thread t = new Thread(() -> loop(lane), "fbc-worker-" + lane);
            t.setDaemon(true);
            t.start();
        }
    }

    private static void loop(int lane) {
        AtomicReference<Runnable> slot = SLOTS[lane];
        for (;;) {
            Runnable r = slot.getAndSet(null);
            if (r == null) {
                LockSupport.parkNanos(1_000_000L);
                continue;
            }
            try {
                r.run();
            } catch (Throwable ignored) {
                // fail-open: a worker task must never kill its thread
            }
        }
    }

    /** Conflating, non-blocking submit; a newer task overwrites an unstarted one. */
    public static void submit(Runnable task) {
        if (task == null) {
            return;
        }
        if (!STARTED.get()) {
            start();
        }
        int lane = (int) ((System.nanoTime() >>> 4) % WORKERS);
        SLOTS[lane].set(task);
    }
}
