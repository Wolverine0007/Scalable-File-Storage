export interface NetworkConnectionSnapshot {
    effectiveType?: string; // 'slow-2g' | '2g' | '3g' | '4g'
    downlink?: number;      // Mbps
    rtt?: number;           // ms
    saveData?: boolean;
}

export interface EnvironmentSnapshot {
    fileSize: number;
    remainingParts: number;
    activeUploadsCount: number;
    online: boolean;
    connection?: NetworkConnectionSnapshot;
    deviceMemoryGb?: number;
    hardwareConcurrency?: number;
}

export interface NavigatorConnectionLike extends EventTarget {
    effectiveType?: string;
    downlink?: number;
    rtt?: number;
    saveData?: boolean;
}

const MB = 1024 * 1024;
const GB = 1024 * MB;

const MIN_CONCURRENCY = 1;
const ABSOLUTE_MAX_CONCURRENCY = 10;

export function readEnvironmentSnapshot(
    fileSize: number,
    remainingParts: number,
    activeUploadsCount: number = 1
): EnvironmentSnapshot {
    const nav = typeof navigator !== 'undefined' ? (navigator as Navigator & {
        connection?: NavigatorConnectionLike;
        mozConnection?: NavigatorConnectionLike;
        webkitConnection?: NavigatorConnectionLike;
        deviceMemory?: number;
    }) : undefined;

    const conn = nav?.connection || nav?.mozConnection || nav?.webkitConnection;

    return {
        fileSize,
        remainingParts,
        activeUploadsCount: Math.max(1, activeUploadsCount),
        online: nav?.onLine ?? true,
        connection: conn
            ? {
                  effectiveType: conn.effectiveType,
                  downlink: conn.downlink,
                  rtt: conn.rtt,
                  saveData: conn.saveData,
              }
            : undefined,
        deviceMemoryGb: nav?.deviceMemory,
        hardwareConcurrency: nav?.hardwareConcurrency,
    };
}

export function getNetworkConnection(): NavigatorConnectionLike | undefined {
    if (typeof navigator === 'undefined') return undefined;
    const nav = navigator as Navigator & {
        connection?: NavigatorConnectionLike;
        mozConnection?: NavigatorConnectionLike;
        webkitConnection?: NavigatorConnectionLike;
    };
    return nav.connection || nav.mozConnection || nav.webkitConnection;
}

function getFileSizeBounds(fileSize: number): { initial: number; max: number } {
    if (fileSize <= 25 * MB) {
        return { initial: 2, max: 3 };
    }
    if (fileSize <= 100 * MB) {
        return { initial: 3, max: 5 };
    }
    if (fileSize <= 500 * MB) {
        return { initial: 4, max: 6 };
    }
    if (fileSize <= 2 * GB) {
        return { initial: 5, max: 8 };
    }
    return { initial: 6, max: ABSOLUTE_MAX_CONCURRENCY };
}

function getNetworkBounds(snapshot: EnvironmentSnapshot): { initialCap: number; maxCap: number } {
    if (!snapshot.online) {
        return { initialCap: 1, maxCap: 1 };
    }

    const conn = snapshot.connection;
    if (!conn) {
        // Browsers without Network Information API (e.g., Safari/Firefox):
        // start conservatively and let runtime AIMD probe upward based on real throughput.
        return { initialCap: 5, maxCap: ABSOLUTE_MAX_CONCURRENCY };
    }

    if (conn.saveData) {
        return { initialCap: 1, maxCap: 2 };
    }

    let initialCap = 6;
    let maxCap = ABSOLUTE_MAX_CONCURRENCY;

    switch (conn.effectiveType) {
        case 'slow-2g':
        case '2g':
            initialCap = 1;
            maxCap = 1;
            break;
        case '3g':
            initialCap = 2;
            maxCap = 3;
            break;
        case '4g':
            initialCap = 6;
            maxCap = ABSOLUTE_MAX_CONCURRENCY;
            break;
        default:
            break;
    }

    if (typeof conn.downlink === 'number' && Number.isFinite(conn.downlink) && conn.downlink > 0) {
        if (conn.downlink < 1.5) {
            initialCap = Math.min(initialCap, 2);
            maxCap = Math.min(maxCap, 2);
        } else if (conn.downlink < 5) {
            initialCap = Math.min(initialCap, 3);
            maxCap = Math.min(maxCap, 4);
        } else if (conn.downlink < 15) {
            initialCap = Math.min(initialCap, 5);
            maxCap = Math.min(maxCap, 6);
        } else if (conn.downlink < 50) {
            initialCap = Math.min(initialCap, 6);
            maxCap = Math.min(maxCap, 8);
        }
    }

    if (typeof conn.rtt === 'number' && Number.isFinite(conn.rtt) && conn.rtt > 0) {
        if (conn.rtt > 400) {
            initialCap = Math.min(initialCap, 2);
            maxCap = Math.min(maxCap, 2);
        } else if (conn.rtt > 200) {
            initialCap = Math.min(initialCap, 3);
            maxCap = Math.min(maxCap, 4);
        } else if (conn.rtt <= 60 && (!conn.effectiveType || conn.effectiveType === '4g')) {
            initialCap = Math.max(initialCap, 6);
        }
    }

    return { initialCap, maxCap };
}

function getDeviceCap(snapshot: EnvironmentSnapshot): number {
    let cap = ABSOLUTE_MAX_CONCURRENCY;

    if (typeof snapshot.deviceMemoryGb === 'number' && Number.isFinite(snapshot.deviceMemoryGb)) {
        if (snapshot.deviceMemoryGb <= 1) {
            cap = Math.min(cap, 2);
        } else if (snapshot.deviceMemoryGb <= 2) {
            cap = Math.min(cap, 3);
        } else if (snapshot.deviceMemoryGb <= 4) {
            cap = Math.min(cap, 6);
        }
    }

    if (typeof snapshot.hardwareConcurrency === 'number' && Number.isFinite(snapshot.hardwareConcurrency)) {
        if (snapshot.hardwareConcurrency <= 2) {
            cap = Math.min(cap, 4);
        }
    }

    return cap;
}

export function computeInitialAndCeiling(snapshot: EnvironmentSnapshot): {
    initial: number;
    ceiling: number;
} {
    const partsCap = Math.max(MIN_CONCURRENCY, snapshot.remainingParts);
    const fileBounds = getFileSizeBounds(snapshot.fileSize);
    const netBounds = getNetworkBounds(snapshot);
    const deviceCap = getDeviceCap(snapshot);

    const rawCeiling = Math.min(fileBounds.max, netBounds.maxCap, deviceCap, partsCap);
    const sharedCeiling = Math.max(
        MIN_CONCURRENCY,
        Math.floor(rawCeiling / Math.max(1, snapshot.activeUploadsCount))
    );
    const ceiling = Math.min(partsCap, Math.max(MIN_CONCURRENCY, sharedCeiling));

    const rawInitial = Math.min(fileBounds.initial, netBounds.initialCap, ceiling);
    const initial = Math.max(MIN_CONCURRENCY, Math.min(ceiling, rawInitial));

    return { initial, ceiling };
}

/**
 * Adaptive AIMD + throughput-aware concurrency controller for multipart uploads.
 * Starts from file size, network, device, and active-upload heuristics, then scales
 * up or down dynamically based on measured per-part latency and aggregate throughput.
 */
export class AdaptiveConcurrencyController {
    private current: number;
    private ceiling: number;
    private consecutiveSuccesses: number = 0;
    private probeCooldownParts: number = 0;
    private emaPartSpeedBps: number = 0;
    private emaAggregateSpeedBps: number = 0;
    private prevAggregateSpeedAtScale: number | null = null;
    private windowStartMs: number;
    private windowBytes: number = 0;

    constructor(snapshot: EnvironmentSnapshot) {
        const { initial, ceiling } = computeInitialAndCeiling(snapshot);
        this.current = initial;
        this.ceiling = ceiling;
        this.windowStartMs = Date.now();
    }

    public getConcurrency(): number {
        return this.current;
    }

    public getCeiling(): number {
        return this.ceiling;
    }

    public getEstimatedSpeedBps(): number {
        return Math.round(this.emaAggregateSpeedBps);
    }

    public refreshEnvironment(snapshot: EnvironmentSnapshot): number {
        const { initial, ceiling } = computeInitialAndCeiling(snapshot);
        const previousCeiling = this.ceiling;
        this.ceiling = ceiling;

        if (this.current > this.ceiling) {
            this.current = this.ceiling;
            this.consecutiveSuccesses = 0;
        } else if (this.ceiling > previousCeiling && this.current < initial) {
            // Network improved (e.g., 3g -> 4g or back online); allow a gentle step up
            this.current = Math.min(this.ceiling, Math.max(this.current, initial));
        }

        return this.current;
    }

    public recordSuccess(bytes: number, durationMs: number, activeWorkers: number): number {
        const safeDurationSec = Math.max(durationMs / 1000, 0.05);
        const partSpeedBps = bytes / safeDurationSec;

        this.emaPartSpeedBps =
            this.emaPartSpeedBps === 0
                ? partSpeedBps
                : this.emaPartSpeedBps * 0.7 + partSpeedBps * 0.3;

        // Measure aggregate throughput across all concurrent workers over a rolling window
        this.windowBytes += bytes;
        const now = Date.now();
        const windowElapsedSec = (now - this.windowStartMs) / 1000;
        if (windowElapsedSec >= 1.5 || this.windowBytes >= bytes * Math.max(2, activeWorkers)) {
            const instantAggregate = this.windowBytes / Math.max(windowElapsedSec, 0.1);
            this.emaAggregateSpeedBps =
                this.emaAggregateSpeedBps === 0
                    ? instantAggregate
                    : this.emaAggregateSpeedBps * 0.6 + instantAggregate * 0.4;
            this.windowStartMs = now;
            this.windowBytes = 0;
        } else if (this.emaAggregateSpeedBps === 0) {
            this.emaAggregateSpeedBps = partSpeedBps * Math.max(1, activeWorkers);
        }

        if (this.probeCooldownParts > 0) {
            this.probeCooldownParts--;
        }

        // Step down if individual chunks are taking too long (bandwidth contention / slow uplink)
        const SLOW_PART_DURATION_MS = 20_000;
        const SLOW_PART_SPEED_BPS = 256 * 1024; // 256 KB/s
        if ((durationMs > SLOW_PART_DURATION_MS || partSpeedBps < SLOW_PART_SPEED_BPS) && this.current > 2) {
            this.current = Math.max(MIN_CONCURRENCY, this.current - 1);
            this.consecutiveSuccesses = 0;
            this.probeCooldownParts = 6;
            this.prevAggregateSpeedAtScale = null;
            return this.current;
        }

        this.consecutiveSuccesses++;

        // Additive scale-up when healthy and not in cooldown
        const requiredStreak = Math.max(3, this.current);
        const HEALTHY_PART_SPEED_BPS = 512 * 1024; // 512 KB/s
        if (
            this.consecutiveSuccesses >= requiredStreak &&
            this.probeCooldownParts === 0 &&
            this.current < this.ceiling &&
            partSpeedBps >= HEALTHY_PART_SPEED_BPS
        ) {
            // If our last scale-up reduced aggregate throughput (>8% drop), revert to sweet spot
            if (
                this.prevAggregateSpeedAtScale !== null &&
                this.emaAggregateSpeedBps > 0 &&
                this.emaAggregateSpeedBps < this.prevAggregateSpeedAtScale * 0.92 &&
                this.current > MIN_CONCURRENCY
            ) {
                this.current = Math.max(MIN_CONCURRENCY, this.current - 1);
                this.consecutiveSuccesses = 0;
                this.probeCooldownParts = 12;
                this.prevAggregateSpeedAtScale = null;
                return this.current;
            }

            this.prevAggregateSpeedAtScale = this.emaAggregateSpeedBps;
            this.current = Math.min(this.ceiling, this.current + 1);
            this.consecutiveSuccesses = 0;
        }

        return this.current;
    }

    public recordFailure(): number {
        this.consecutiveSuccesses = 0;
        this.prevAggregateSpeedAtScale = null;
        this.probeCooldownParts = 6;

        // Multiplicative decrease on congestion / network / retry error
        this.current = Math.max(MIN_CONCURRENCY, Math.floor(this.current / 2));
        return this.current;
    }
}
