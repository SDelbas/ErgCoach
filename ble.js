// Concept2 PM5 Web Bluetooth + FTMS fallback + Built-in Demo PM5 Simulator

export const PM5_UUIDS = {
  C2_DISCOVERY: 'ce060000-43e5-11e4-916c-0800200c9a66',
  C2_ROWING: 'ce060030-43e5-11e4-916c-0800200c9a66',
  GENERAL_STATUS: 'ce060031-43e5-11e4-916c-0800200c9a66',
  ADDITIONAL_1: 'ce060032-43e5-11e4-916c-0800200c9a66',
  ADDITIONAL_2: 'ce060033-43e5-11e4-916c-0800200c9a66',
  STROKE_DATA: 'ce060035-43e5-11e4-916c-0800200c9a66',
  FTMS_SERVICE: 0x1826,
  FTMS_ROWER_DATA: 0x2ad1
};

export const RowingMath = {
  paceToWatts(paceSec500) {
    if (!paceSec500 || paceSec500 <= 30) return 0;
    const pacePerM = paceSec500 / 500;
    return Math.max(0, Math.round(2.80 / Math.pow(pacePerM, 3)));
  },
  caloriesPerHour(watts) {
    if (!watts || watts <= 0) return 0;
    return Math.round((watts * 4 + 300) * 0.86);
  },
  estimateCalories(avgWatts, durationSec) {
    if (!avgWatts || !durationSec) return 0;
    return Math.round(this.caloriesPerHour(avgWatts) * (durationSec / 3600));
  },
  formatPace(paceSec500) {
    if (!paceSec500 || paceSec500 <= 30 || paceSec500 > 600) return '--:--.-';
    const totalTenths = Math.round(paceSec500 * 10);
    const mins = Math.floor(totalTenths / 600);
    const secs = Math.floor((totalTenths % 600) / 10);
    const tenths = totalTenths % 10;
    return `${mins}:${String(secs).padStart(2, '0')}.${tenths}`;
  },
  formatDuration(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
    return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  }
};

export function initialTelemetry() {
  return {
    state: 'DISCONNECTED', // DISCONNECTED | CONNECTING | CONNECTED | SIMULATING | ERROR
    deviceName: null,
    statusMessage: 'Tap Connect PM5 (Bluetooth) or try Demo PM5.',
    isRowing: false,
    elapsedSeconds: 0,
    distanceMeters: 0,
    currentPaceSec500: 0,
    avgPaceSec500: 0,
    bestPaceSec500: 0,
    strokeRateSpm: 0,
    watts: 0,
    avgWatts: 0,
    heartRateBpm: null,
    maxHeartRateBpm: null,
    calories: 0,
    dragFactor: null,
    strokeCount: 0,
    splits: []
  };
}

export class Pm5Controller {
  constructor(onUpdate) {
    this.onUpdate = onUpdate;
    this.telemetry = initialTelemetry();
    this.device = null;
    this.simTimer = null;
    this.wakeLock = null;
    this.resetAggregates();
  }

  resetAggregates() {
    this.lastSplitDist = 0;
    this.hrSum = 0;
    this.hrCount = 0;
    this.wattsSum = 0;
    this.wattsCount = 0;
    this.spmSum = 0;
    this.spmCount = 0;
  }

  emit(patch) {
    this.telemetry = { ...this.telemetry, ...patch };
    this.onUpdate(this.telemetry);
  }

  async requestWakeLock() {
    try {
      if ('wakeLock' in navigator) {
        this.wakeLock = await navigator.wakeLock.request('screen');
      }
    } catch (_) {}
  }

  releaseWakeLock() {
    try { this.wakeLock?.release(); } catch (_) {}
    this.wakeLock = null;
  }

  async connectPm5() {
    this.stop();
    if (!navigator.bluetooth) {
      this.emit({
        state: 'ERROR',
        statusMessage: 'Web Bluetooth requires Chrome on Android (or desktop Chrome) over HTTPS.'
      });
      return;
    }

    try {
      this.resetAggregates();
      this.emit({ state: 'CONNECTING', statusMessage: 'Wake your PM5 and select it from the Bluetooth list…' });
      const device = await navigator.bluetooth.requestDevice({
        filters: [
          { namePrefix: 'PM5' },
          { services: [PM5_UUIDS.C2_DISCOVERY] },
          { services: [PM5_UUIDS.C2_ROWING] },
          { services: [PM5_UUIDS.FTMS_SERVICE] }
        ],
        optionalServices: [PM5_UUIDS.C2_ROWING, PM5_UUIDS.C2_DISCOVERY, PM5_UUIDS.FTMS_SERVICE]
      });

      this.device = device;
      device.addEventListener('gattserverdisconnected', () => {
        this.releaseWakeLock();
        this.emit({ state: 'DISCONNECTED', statusMessage: 'Disconnected from PM5.' });
      });

      const server = await device.gatt.connect();
      await this.requestWakeLock();

      let subscribed = false;
      try {
        const c2 = await server.getPrimaryService(PM5_UUIDS.C2_ROWING);
        const ids = [
          [PM5_UUIDS.GENERAL_STATUS, (dv) => this.parseGeneral(dv)],
          [PM5_UUIDS.ADDITIONAL_1, (dv) => this.parseAdd1(dv)],
          [PM5_UUIDS.ADDITIONAL_2, (dv) => this.parseAdd2(dv)],
          [PM5_UUIDS.STROKE_DATA, (dv) => this.parseStroke(dv)]
        ];
        for (const [uuid, handler] of ids) {
          try {
            const ch = await c2.getCharacteristic(uuid);
            await ch.startNotifications();
            ch.addEventListener('characteristicvaluechanged', (e) => handler(e.target.value));
            subscribed = true;
          } catch (_) {}
        }
      } catch (_) {}

      if (!subscribed) {
        const ftms = await server.getPrimaryService(PM5_UUIDS.FTMS_SERVICE);
        const ch = await ftms.getCharacteristic(PM5_UUIDS.FTMS_ROWER_DATA);
        await ch.startNotifications();
        ch.addEventListener('characteristicvaluechanged', (e) => this.parseFtms(e.target.value));
      }

      this.emit({
        state: 'CONNECTED',
        deviceName: device.name || 'Concept2 PM5',
        statusMessage: `Connected to ${device.name || 'PM5'} — pull the handle when ready!`
      });
    } catch (err) {
      this.emit({
        state: 'DISCONNECTED',
        statusMessage: err?.name === 'NotFoundError'
          ? 'Bluetooth selection cancelled.'
          : `Bluetooth error: ${err?.message || err}`
      });
    }
  }

  startSimulator() {
    this.stop();
    this.resetAggregates();
    this.requestWakeLock();

    let elapsed = 0;
    let dist = 0;
    let strokes = 0;
    let bestPace = 0;
    let maxHr = 110;
    let totalWatts = 0;
    let ticks = 0;
    const splits = [];

    this.emit({
      state: 'SIMULATING',
      deviceName: 'PM5 Demo Simulator',
      statusMessage: 'Demo Mode active — simulating Concept2 PM5 telemetry',
      isRowing: true,
      dragFactor: 118
    });

    this.simTimer = setInterval(() => {
      elapsed += 1;
      ticks += 1;
      const warm = Math.min(1, elapsed / 300);
      const pace = 152 - warm * 10 + Math.sin(elapsed / 18) * 1.5 + (Math.random() - 0.5) * 1.2;
      dist += 500 / pace;
      const spm = Math.min(24, Math.max(18, Math.round(20 + warm * 2 + (Math.random() > 0.7 ? 1 : 0))));
      if (ticks % Math.max(2, Math.round(60 / spm)) === 0) strokes += 1;

      const watts = RowingMath.paceToWatts(pace);
      totalWatts += watts;
      const avgWatts = Math.round(totalWatts / ticks);
      const avgPace = dist > 10 ? (elapsed / dist) * 500 : pace;
      if (!bestPace || pace < bestPace) bestPace = pace;

      const hr = Math.min(162, Math.max(112, Math.round(118 + warm * 26 + Math.sin(elapsed / 24) * 2)));
      if (hr > maxHr) maxHr = hr;
      const calories = RowingMath.estimateCalories(avgWatts, elapsed);

      if (Math.floor(dist) - this.lastSplitDist >= 250) {
        this.lastSplitDist = Math.floor(dist / 250) * 250;
        splits.push({
          index: splits.length + 1,
          elapsedSeconds: elapsed,
          distanceMeters: Math.round(dist),
          paceSec500: pace,
          watts,
          strokeRate: spm,
          heartRate: hr
        });
      }

      this.emit({
        isRowing: true,
        elapsedSeconds: elapsed,
        distanceMeters: dist,
        currentPaceSec500: pace,
        avgPaceSec500: avgPace,
        bestPaceSec500: bestPace,
        strokeRateSpm: spm,
        watts,
        avgWatts,
        heartRateBpm: hr,
        maxHeartRateBpm: maxHr,
        calories,
        dragFactor: 118,
        strokeCount: strokes,
        splits: [...splits]
      });
    }, 1000);
  }

  stop() {
    if (this.simTimer) {
      clearInterval(this.simTimer);
      this.simTimer = null;
    }
    if (this.device?.gatt?.connected) {
      this.device.gatt.disconnect();
    }
    this.device = null;
    this.releaseWakeLock();
    this.telemetry = initialTelemetry();
    this.onUpdate(this.telemetry);
  }

  readU24(dv, off) {
    return dv.getUint8(off) | (dv.getUint8(off + 1) << 8) | (dv.getUint8(off + 2) << 16);
  }

  parseGeneral(dv) {
    if (dv.byteLength < 19) return;
    const elapsed = this.readU24(dv, 0) / 100;
    const dist = this.readU24(dv, 3) / 10;
    const rowingState = dv.getUint8(9);
    const drag = dv.getUint8(18);
    const splits = [...this.telemetry.splits];
    if (Math.floor(dist) - this.lastSplitDist >= 250 && this.telemetry.currentPaceSec500 > 60) {
      this.lastSplitDist = Math.floor(dist / 250) * 250;
      splits.push({
        index: splits.length + 1,
        elapsedSeconds: Math.round(elapsed),
        distanceMeters: Math.round(dist),
        paceSec500: this.telemetry.currentPaceSec500,
        watts: this.telemetry.watts,
        strokeRate: this.telemetry.strokeRateSpm,
        heartRate: this.telemetry.heartRateBpm
      });
    }
    this.emit({
      elapsedSeconds: elapsed,
      distanceMeters: dist,
      isRowing: rowingState === 1 || elapsed > this.telemetry.elapsedSeconds,
      dragFactor: drag >= 50 && drag <= 250 ? drag : this.telemetry.dragFactor,
      splits
    });
  }

  parseAdd1(dv) {
    if (dv.byteLength < 11) return;
    const spm = dv.getUint8(5);
    const rawHr = dv.getUint8(6);
    const hr = rawHr >= 35 && rawHr <= 220 ? rawHr : null;
    const currentPace = dv.getUint16(7, true) / 100;
    const avgPace = dv.getUint16(9, true) / 100;
    const watts = currentPace > 30 ? RowingMath.paceToWatts(currentPace) : 0;

    if (hr) { this.hrSum += hr; this.hrCount += 1; }
    if (spm >= 10 && spm <= 60) { this.spmSum += spm; this.spmCount += 1; }
    if (watts > 0) { this.wattsSum += watts; this.wattsCount += 1; }

    const prevBest = this.telemetry.bestPaceSec500;
    const bestPace = currentPace > 60 ? (!prevBest ? currentPace : Math.min(prevBest, currentPace)) : prevBest;
    const maxHr = hr ? Math.max(this.telemetry.maxHeartRateBpm || 0, hr) : this.telemetry.maxHeartRateBpm;

    this.emit({
      strokeRateSpm: spm,
      heartRateBpm: hr ?? this.telemetry.heartRateBpm,
      maxHeartRateBpm: maxHr,
      currentPaceSec500: currentPace,
      avgPaceSec500: avgPace > 0 ? avgPace : this.telemetry.avgPaceSec500,
      bestPaceSec500: bestPace,
      watts
    });
  }

  parseAdd2(dv) {
    if (dv.byteLength < 8) return;
    const avgWatts = dv.getUint16(4, true);
    const calories = dv.getUint16(6, true);
    this.emit({
      avgWatts: avgWatts > 0 ? avgWatts : this.telemetry.avgWatts,
      calories: calories > 0 ? calories : this.telemetry.calories
    });
  }

  parseStroke(dv) {
    if (dv.byteLength < 18) return;
    const strokeCount = dv.getUint16(16, true);
    this.emit({ strokeCount });
  }

  parseFtms(dv) {
    if (dv.byteLength < 4) return;
    const flags = dv.getUint16(0, true);
    let off = 2;
    let spm = this.telemetry.strokeRateSpm;
    let strokes = this.telemetry.strokeCount;
    if ((flags & 0x01) === 0 && dv.byteLength >= off + 3) {
      spm = Math.round(dv.getUint8(off) / 2);
      strokes = dv.getUint16(off + 1, true);
      off += 3;
    }
    if (flags & 0x02) off += 1;
    let dist = this.telemetry.distanceMeters;
    if ((flags & 0x04) && dv.byteLength >= off + 3) {
      dist = this.readU24(dv, off);
      off += 3;
    }
    let pace = this.telemetry.currentPaceSec500;
    if ((flags & 0x08) && dv.byteLength >= off + 2) {
      pace = dv.getUint16(off, true);
      off += 2;
    }
    if (flags & 0x10) off += 2;
    let watts = this.telemetry.watts;
    if ((flags & 0x20) && dv.byteLength >= off + 2) {
      watts = dv.getUint16(off, true);
    }
    this.emit({ isRowing: true, strokeRateSpm: spm, strokeCount: strokes, distanceMeters: dist, currentPaceSec500: pace, watts });
  }

  getAverages() {
    return {
      avgHr: this.hrCount > 0 ? Math.round(this.hrSum / this.hrCount) : this.telemetry.heartRateBpm,
      avgSpm: this.spmCount > 0 ? Math.round(this.spmSum / this.spmCount) : this.telemetry.strokeRateSpm,
      avgWatts: this.wattsCount > 0 ? Math.round(this.wattsSum / this.wattsCount) : this.telemetry.avgWatts
    };
  }
}
