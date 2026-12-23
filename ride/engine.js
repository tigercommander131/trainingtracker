/* Tarmac engine: speed filter, ride recorder, route follower. No DOM in here, so it can be tested in Node. */
(function (root) {
  const RAD = Math.PI / 180, R = 6371008.8;

  function hav(aLat, aLng, bLat, bLng) {
    const dLat = (bLat - aLat) * RAD, dLng = (bLng - aLng) * RAD;
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * RAD) * Math.cos(bLat * RAD) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
  }
  function bearing(aLat, aLng, bLat, bLng) {
    const y = Math.sin((bLng - aLng) * RAD) * Math.cos(bLat * RAD);
    const x = Math.cos(aLat * RAD) * Math.sin(bLat * RAD) - Math.sin(aLat * RAD) * Math.cos(bLat * RAD) * Math.cos((bLng - aLng) * RAD);
    return (Math.atan2(y, x) / RAD + 360) % 360;
  }

  /* Turns raw GPS fixes into a steady speed in m/s.
     The phone's own Doppler speed is used when present; otherwise speed comes from recent positions. */
  class Speedo {
    constructor() { this.buf = []; this.v = 0; this.raw = 0; this.last = null; this.bad = 0; this.heading = null; this.source = '-'; }
    push(f) {
      const last = this.last;
      if (last && f.t <= last.t) return this.v;
      const dt = last ? (f.t - last.t) / 1000 : 1;
      if (dt > 12) { this.buf = []; this.bad = 0; }
      this.buf.push(f);
      while (this.buf.length > 2 && f.t - this.buf[0].t > 5000) this.buf.shift();

      let raw;
      if (f.speed != null && f.speed >= 0 && isFinite(f.speed)) { raw = f.speed; this.source = 'GPS speed'; }
      else {
        this.source = 'Position';
        let ref = null;
        for (const b of this.buf) if (f.t - b.t >= 1800) ref = b;
        if (ref) {
          const d = hav(ref.lat, ref.lng, f.lat, f.lng);
          raw = d < Math.max(3, Math.min(f.acc, 30) * 0.35) ? 0 : d / ((f.t - ref.t) / 1000);
        } else raw = this.v;
      }
      // A bike can't gain 9 m/s in a second: treat that as a glitch unless it keeps happening.
      if (last && raw - this.raw > 9 * dt + 2 && this.bad < 2) { this.bad++; this.last = f; return this.v; }
      this.bad = 0;
      if (raw < 0.5) raw = 0;
      this.raw = raw;
      const a = last && dt < 12 ? 1 - Math.exp(-dt / 0.55) : 1;
      this.v += (raw - this.v) * a;
      if (raw === 0 && this.v < 0.6) this.v = 0;

      if (raw > 1.2) {
        if (f.heading != null && isFinite(f.heading) && f.heading >= 0) this.heading = f.heading;
        else {
          const b = this.buf[0];
          if (b !== f && hav(b.lat, b.lng, f.lat, f.lng) > 6) this.heading = bearing(b.lat, b.lng, f.lat, f.lng);
        }
      }
      this.last = f;
      return this.v;
    }
  }

  /* pts row: [lat, lng, time, speed m/s, altitude|null, distance m, moving ms] */
  class Recorder {
    constructor(now) {
      this.id = now; this.start = now; this.end = null; this.name = '';
      this.pts = []; this.dist = 0; this.moving = 0; this.top = 0; this.gain = 0;
      this.pausedMs = 0; this.pausedAt = null; this.gaps = 0;
      this._a = null; this._t = null; this._pr = 0; this._alt = null; this._altRef = null; this._rej = 0;
    }
    static from(o) { return Object.assign(new Recorder(o.start), o); }
    toJSON() { return Object.assign({}, this); }
    pause(now) { if (this.pausedAt == null) this.pausedAt = now; }
    resume(now) {
      if (this.pausedAt != null) { this.pausedMs += now - this.pausedAt; this.pausedAt = null; }
      this._a = null; this._t = null; this._pr = 0;
    }
    elapsed(now) { return Math.max(0, (this.end || this.pausedAt || now) - this.start - this.pausedMs); }
    get avg() { return this.moving > 0 ? this.dist / (this.moving / 1000) : 0; }
    add(f, v, raw) {
      if (this.pausedAt != null || f.acc > 45) return false;
      const dt = this._t == null ? 0 : f.t - this._t;
      if (this._t != null && dt <= 0) return false;
      const gap = dt > 10000;
      this._t = f.t;
      const moving = v >= 0.5;

      if (f.alt != null && isFinite(f.alt) && (f.altAcc == null || f.altAcc <= 20)) {
        this._alt = this._alt == null ? f.alt : this._alt + (f.alt - this._alt) * 0.2;
        if (this._altRef == null) this._altRef = this._alt;
        else if (this._alt - this._altRef > 3) { this.gain += this._alt - this._altRef; this._altRef = this._alt; }
        else if (this._altRef - this._alt > 3) this._altRef = this._alt;
      }
      // Top speed needs two good readings in a row, so one bad fix can't set a record.
      if (f.acc <= 25) { this.top = Math.max(this.top, Math.min(raw, this._pr)); this._pr = raw; } else this._pr = 0;

      if (!this._a) { this._a = f; this._push(f, v); return true; }
      if (moving && !gap) this.moving += dt;
      const a = this._a, d = hav(a.lat, a.lng, f.lat, f.lng), sec = (f.t - a.t) / 1000;
      if (gap) {
        // Phone locked or tunnel: bridge it in a straight line if the numbers are believable.
        if (d > 40 && d / (dt / 1000) < 28) { this.dist += d; this.moving += dt; this.gaps++; }
        this._a = f; this._push(f, v); return true;
      }
      if (!moving) return false;
      if (d < Math.max(4, Math.min(f.acc, 20) * 0.4)) return false;
      if (d / Math.max(sec, 0.5) > 40) { if (++this._rej > 4) { this._a = f; this._rej = 0; } return false; }
      this._rej = 0;
      this.dist += d; this._a = f; this._push(f, v);
      return true;
    }
    _push(f, v) {
      this.pts.push([+f.lat.toFixed(6), +f.lng.toFixed(6), Math.round(f.t), +v.toFixed(2), this._alt == null ? null : +this._alt.toFixed(1), +this.dist.toFixed(1), Math.round(this.moving)]);
    }
  }

  function splits(pts, unit) {
    const out = []; let next = unit, pd = 0, pm = 0;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      while (b[5] >= next) {
        const k = (next - a[5]) / Math.max(1e-6, b[5] - a[5]), m = a[6] + (b[6] - a[6]) * k;
        out.push({ d: unit, ms: m - pm }); pm = m; pd = next; next += unit;
      }
    }
    const l = pts[pts.length - 1];
    if (l && l[5] - pd > unit * 0.1) out.push({ d: l[5] - pd, ms: l[6] - pm, part: true });
    return out;
  }

  function ordinal(n) { return n + (['th', 'st', 'nd', 'rd'][n % 100 > 10 && n % 100 < 14 ? 0 : n % 10] || 'th'); }
  function describe(m, name) {
    const mod = m.modifier || '', onto = name ? ' onto ' + name : '';
    const icon = mod.includes('uturn') ? 'uturn' : mod.includes('sharp left') ? 'left' : mod.includes('sharp right') ? 'right'
      : mod.includes('slight left') ? 'sleft' : mod.includes('slight right') ? 'sright' : mod.includes('left') ? 'left' : mod.includes('right') ? 'right' : 'up';
    switch (m.type) {
      case 'depart': return { icon: 'up', text: 'Head off' + (name ? ' on ' + name : '') };
      case 'arrive': return { icon: 'flag', text: 'You have arrived' };
      case 'roundabout': case 'rotary': case 'exit roundabout': case 'exit rotary':
        return { icon: 'round', text: m.exit ? 'At the roundabout, take the ' + ordinal(m.exit) + ' exit' + onto : 'Go through the roundabout' + onto };
      case 'new name': case 'continue': case 'notification':
        if (mod.includes('uturn')) return { icon, text: 'Make a U-turn' + onto };
        return mod === 'straight' || !mod || m.type !== 'continue' ? { icon: 'up', text: 'Continue' + onto, soft: true } : { icon, text: 'Keep ' + (mod.includes('left') ? 'left' : 'right') + onto };
      case 'fork': return { icon, text: 'Keep ' + (mod.includes('left') ? 'left' : mod.includes('right') ? 'right' : 'straight') + onto };
      case 'merge': return { icon, text: 'Merge' + onto };
      default:
        if (mod.includes('uturn')) return { icon, text: 'Make a U-turn' + onto };
        if (mod === 'straight') return { icon: 'up', text: 'Go straight' + onto };
        return { icon, text: 'Turn ' + (mod || 'ahead') + onto };
    }
  }

  class Route {
    constructor(osrm, dest) {
      this.dest = dest; this.dur = osrm.duration;
      this.c = osrm.geometry.coordinates.map(p => [p[1], p[0]]);
      this.cum = [0];
      for (let i = 1; i < this.c.length; i++) this.cum.push(this.cum[i - 1] + hav(...this.c[i - 1], ...this.c[i]));
      this.dist = this.cum[this.cum.length - 1];
      const steps = osrm.legs.flatMap(l => l.steps), sum = steps.reduce((s, x) => s + x.distance, 0) || 1;
      let at = 0; this.steps = [];
      for (const s of steps) {
        const d = describe(s.maneuver, s.name);
        if (!d.soft) this.steps.push({ at: at / sum * this.dist, icon: d.icon, text: d.text });
        at += s.distance;
      }
      this.along = 0; this.i = 0;
    }
    _scan(lat, lng, from, to) {
      const kx = Math.cos(lat * RAD) * R * RAD, ky = R * RAD; let best = { off: Infinity };
      for (let i = Math.max(0, from); i < Math.min(this.c.length - 1, to); i++) {
        const [aLat, aLng] = this.c[i], [bLat, bLng] = this.c[i + 1];
        const ax = (aLng - lng) * kx, ay = (aLat - lat) * ky, dx = (bLng - aLng) * kx, dy = (bLat - aLat) * ky;
        const L = dx * dx + dy * dy, k = L ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L)) : 0;
        const off = Math.hypot(ax + dx * k, ay + dy * k);
        if (off < best.off) best = { off, i, along: this.cum[i] + (this.cum[i + 1] - this.cum[i]) * k };
      }
      return best;
    }
    progress(lat, lng) {
      let to = this.i; while (to < this.c.length - 1 && this.cum[to] < this.along + 300) to++;
      let b = this._scan(lat, lng, this.i - 3, to + 1);
      if (b.off > 40) { const g = this._scan(lat, lng, 0, this.c.length); if (g.off < b.off - 15) b = g; }
      if (b.off < 60) { this.i = b.i; this.along = b.along; }
      const next = this.steps.find(s => s.at > this.along + 4) || this.steps[this.steps.length - 1];
      return { off: b.off, left: this.dist - this.along, next, to: Math.max(0, next.at - this.along) };
    }
  }

  function gpx(r) {
    const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    return '<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Tarmac" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>' + esc(r.name) + '</name><type>cycling</type><trkseg>\n' +
      r.pts.map(p => `<trkpt lat="${p[0]}" lon="${p[1]}">${p[4] == null ? '' : `<ele>${p[4]}</ele>`}<time>${new Date(p[2]).toISOString()}</time></trkpt>`).join('\n') + '\n</trkseg></trk></gpx>';
  }

  const api = { hav, bearing, Speedo, Recorder, Route, splits, describe, gpx };
  if (typeof module !== 'undefined') module.exports = api; else root.Tarmac = api;
})(this);
