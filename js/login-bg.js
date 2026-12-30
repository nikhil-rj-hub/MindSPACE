// Interactive Diamond Lattice Canvas Background (Login Page Only)
//
// Geometry:
//   - Squares of side length s = 48px rotated 45 degrees.
//   - Half-diagonal h = s / sqrt(2) = 24 * sqrt(2) (~33.941125px).
//   - Cell (u, v) in Z^2 has center:
//       x_c = (u - v) * h
//       y_c = (u + v) * h
//     and vertices (x_c, y_c - h), (x_c + h, y_c), (x_c, y_c + h), (x_c - h, y_c).
//   - Exact rotated-diamond hit detection for point (x, y):
//       u = Math.round((x + y) / (2 * h))
//       v = Math.round((y - x) / (2 * h))
//     which is mathematically equivalent to |x - x_c| + |y - y_c| <= h.

class LoginDiamondBackground {
  static SIDE_LENGTH = 48;
  static HALF_DIAG = LoginDiamondBackground.SIDE_LENGTH / Math.SQRT2;
  static BG_COLOR = '#09090b';
  static BORDER_COLOR = 'rgba(255, 255, 255, 0.08)';
  static FADE_DURATION_MS = 600;
  static GLOW_RADIUS = LoginDiamondBackground.SIDE_LENGTH * 2.15;
  static _activeInstance = null;

  static pointToCell(x, y, halfDiag = LoginDiamondBackground.HALF_DIAG) {
    const denom = 2 * halfDiag;
    const u = Math.round((x + y) / denom);
    const v = Math.round((y - x) / denom);
    return { u, v };
  }

  static cellToCenter(u, v, halfDiag = LoginDiamondBackground.HALF_DIAG) {
    return {
      x: (u - v) * halfDiag,
      y: (u + v) * halfDiag,
    };
  }

  static isPointInCell(x, y, u, v, halfDiag = LoginDiamondBackground.HALF_DIAG) {
    const center = LoginDiamondBackground.cellToCenter(u, v, halfDiag);
    return Math.abs(x - center.x) + Math.abs(y - center.y) <= halfDiag + 1e-9;
  }

  static getActiveInstance() {
    return LoginDiamondBackground._activeInstance;
  }

  static destroyActive() {
    if (LoginDiamondBackground._activeInstance) {
      LoginDiamondBackground._activeInstance.destroy();
    }
  }

  constructor(container) {
    // Prevent duplicate instances when login page renders repeatedly.
    LoginDiamondBackground.destroyActive();

    this.container = container;
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'login-diamond-bg';
    this.canvas.setAttribute('aria-hidden', 'true');
    this.ctx =
      typeof this.canvas.getContext === 'function' ? this.canvas.getContext('2d') : null;

    this.width = 0;
    this.height = 0;
    this.dpr = 1;
    this.activeCells = new Map();
    this.rafId = null;
    this.lastFrameTime = null;
    this.destroyed = false;
    this.reducedMotion = this._detectReducedMotion();

    this._mediaQuery =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;

    this._onPointerMove = this._handlePointer.bind(this);
    this._onPointerDown = this._handlePointer.bind(this);
    this._onResize = this._handleResize.bind(this);
    this._onMotionChange = this._handleMotionChange.bind(this);
    this._onFrame = this._tick.bind(this);

    this.mount();
    LoginDiamondBackground._activeInstance = this;
  }

  _detectReducedMotion() {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      try {
        const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
        return Boolean(mq && mq.matches);
      } catch (_) {
        return false;
      }
    }
    return false;
  }

  mount() {
    if (!this.container) return;

    // Insert canvas as first child so it sits behind the foreground login card.
    if (typeof this.container.insertBefore === 'function' && this.container.firstChild) {
      this.container.insertBefore(this.canvas, this.container.firstChild);
    } else {
      this.container.appendChild(this.canvas);
    }

    this._resizeCanvas();
    this.draw();

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('pointermove', this._onPointerMove, { passive: true });
      window.addEventListener('pointerdown', this._onPointerDown, { passive: true });
      window.addEventListener('resize', this._onResize, { passive: true });
    }

    if (this._mediaQuery) {
      if (typeof this._mediaQuery.addEventListener === 'function') {
        this._mediaQuery.addEventListener('change', this._onMotionChange);
      } else if (typeof this._mediaQuery.addListener === 'function') {
        this._mediaQuery.addListener(this._onMotionChange);
      }
    }
  }

  _handleMotionChange(event) {
    if (this.destroyed) return;
    this.reducedMotion = Boolean(event && event.matches);
    if (this.reducedMotion) {
      this.activeCells.clear();
      this._stopAnimation();
      this.draw();
    }
  }

  _handleResize() {
    if (this.destroyed) return;
    this._resizeCanvas();
    this.draw();
  }

  _resizeCanvas() {
    const winW =
      typeof window !== 'undefined' && typeof window.innerWidth === 'number'
        ? window.innerWidth
        : 1280;
    const winH =
      typeof window !== 'undefined' && typeof window.innerHeight === 'number'
        ? window.innerHeight
        : 800;
    const rawDpr =
      typeof window !== 'undefined' && typeof window.devicePixelRatio === 'number'
        ? window.devicePixelRatio
        : 1;

    this.width = Math.max(1, winW);
    this.height = Math.max(1, winH);
    this.dpr = Math.min(Math.max(1, rawDpr), 2);

    this.canvas.width = Math.round(this.width * this.dpr);
    this.canvas.height = Math.round(this.height * this.dpr);

    if (this.ctx && typeof this.ctx.setTransform === 'function') {
      this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    }
  }

  _handlePointer(event) {
    if (this.destroyed || this.reducedMotion || !event) return;
    const clientX = typeof event.clientX === 'number' ? event.clientX : null;
    const clientY = typeof event.clientY === 'number' ? event.clientY : null;
    if (clientX === null || clientY === null) return;

    const rect =
      typeof this.canvas.getBoundingClientRect === 'function'
        ? this.canvas.getBoundingClientRect()
        : { left: 0, top: 0 };

    const x = clientX - rect.left;
    const y = clientY - rect.top;

    this.illuminateAt(x, y);
  }

  illuminateAt(x, y) {
    if (this.destroyed || this.reducedMotion) return;

    const h = LoginDiamondBackground.HALF_DIAG;
    const radius = LoginDiamondBackground.GLOW_RADIUS;
    const hit = LoginDiamondBackground.pointToCell(x, y, h);

    for (let du = -2; du <= 2; du++) {
      for (let dv = -2; dv <= 2; dv++) {
        const u = hit.u + du;
        const v = hit.v + dv;
        const center = LoginDiamondBackground.cellToCenter(u, v, h);
        const dist = Math.hypot(x - center.x, y - center.y);

        let intensity = 0;
        if (du === 0 && dv === 0) {
          intensity = 1.0;
        } else if (dist < radius) {
          const normalized = 1 - dist / radius;
          intensity = normalized * normalized * 0.72;
        }

        if (intensity > 0.02) {
          const key = `${u},${v}`;
          const prev = this.activeCells.get(key);
          if (!prev || intensity > prev.intensity) {
            this.activeCells.set(key, { u, v, intensity });
          }
        }
      }
    }

    if (this.activeCells.size > 0) {
      this._startAnimation();
    }
  }

  _startAnimation() {
    if (this.destroyed || this.reducedMotion || this.rafId !== null) return;
    if (typeof requestAnimationFrame !== 'function') {
      this.draw();
      return;
    }
    this.lastFrameTime = null;
    this.rafId = requestAnimationFrame(this._onFrame);
  }

  _stopAnimation() {
    if (this.rafId !== null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.rafId);
      }
      this.rafId = null;
    }
    this.lastFrameTime = null;
  }

  _tick(timestamp) {
    if (this.destroyed) {
      this._stopAnimation();
      return;
    }

    const now = typeof timestamp === 'number' ? timestamp : Date.now();
    const dt =
      this.lastFrameTime === null ? 16.67 : Math.min(Math.max(0, now - this.lastFrameTime), 100);
    this.lastFrameTime = now;

    const decay = dt / LoginDiamondBackground.FADE_DURATION_MS;
    for (const [key, cell] of this.activeCells.entries()) {
      cell.intensity -= decay;
      if (cell.intensity <= 0.005) {
        this.activeCells.delete(key);
      }
    }

    this.draw();

    if (this.activeCells.size > 0 && !this.reducedMotion) {
      this.rafId = requestAnimationFrame(this._onFrame);
    } else {
      this.rafId = null;
      this.lastFrameTime = null;
    }
  }

  draw() {
    const ctx = this.ctx;
    if (!ctx || this.width <= 0 || this.height <= 0) return;

    const w = this.width;
    const hgt = this.height;
    const halfDiag = LoginDiamondBackground.HALF_DIAG;

    // 1. Dark base fill (#09090b)
    ctx.fillStyle = LoginDiamondBackground.BG_COLOR;
    ctx.fillRect(0, 0, w, hgt);

    // 2. Glowing active diamonds (soft radial purple/blue palette)
    if (!this.reducedMotion && this.activeCells.size > 0) {
      for (const cell of this.activeCells.values()) {
        const alpha = Math.min(1, Math.max(0, cell.intensity));
        const eased = alpha * alpha * (3 - 2 * alpha); // smoothstep
        const center = LoginDiamondBackground.cellToCenter(cell.u, cell.v, halfDiag);

        // Skip off-screen diamonds
        if (
          center.x + halfDiag < 0 ||
          center.x - halfDiag > w ||
          center.y + halfDiag < 0 ||
          center.y - halfDiag > hgt
        ) {
          continue;
        }

        // Interpolate between muted forest-sage (outer) and soft luminous sage (core)
        const r = Math.round(62 + 54 * eased);
        const g = Math.round(98 + 64 * eased);
        const b = Math.round(78 + 46 * eased);

        ctx.beginPath();
        ctx.moveTo(center.x, center.y - halfDiag);
        ctx.lineTo(center.x + halfDiag, center.y);
        ctx.lineTo(center.x, center.y + halfDiag);
        ctx.lineTo(center.x - halfDiag, center.y);
        ctx.closePath();

        ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${(0.30 * eased).toFixed(4)})`;
        ctx.fill();

        ctx.lineWidth = 1;
        ctx.strokeStyle = `rgba(148, 186, 158, ${(0.56 * eased).toFixed(4)})`;
        ctx.stroke();
      }
    }

    // 3. Base 1px diamond lattice outlines (exact 45-degree rotated 48px squares)
    // Edges lie on x + y = (2k + 1) * halfDiag and y - x = (2m + 1) * halfDiag.
    const step = 2 * halfDiag;
    ctx.beginPath();
    ctx.lineWidth = 1;
    ctx.strokeStyle = LoginDiamondBackground.BORDER_COLOR;

    // Family 1: x + y = c (slope -1), covering [0, w + hgt]
    const minC1 = Math.floor(-halfDiag / step) * step + halfDiag;
    const maxC1 = w + hgt + halfDiag;
    for (let c = minC1; c <= maxC1; c += step) {
      // Intersect x + y = c with viewport [0, w] x [0, hgt]
      const xStart = Math.max(0, c - hgt);
      const yStart = c - xStart;
      const xEnd = Math.min(w, c);
      const yEnd = c - xEnd;
      if (xStart <= xEnd) {
        ctx.moveTo(xStart, yStart);
        ctx.lineTo(xEnd, yEnd);
      }
    }

    // Family 2: y - x = c (slope +1), covering [-w, hgt]
    const minC2 = Math.floor((-w - halfDiag) / step) * step + halfDiag;
    const maxC2 = hgt + halfDiag;
    for (let c = minC2; c <= maxC2; c += step) {
      // Intersect y - x = c with viewport [0, w] x [0, hgt]
      const xStart = Math.max(0, -c);
      const yStart = xStart + c;
      const xEnd = Math.min(w, hgt - c);
      const yEnd = xEnd + c;
      if (xStart <= xEnd) {
        ctx.moveTo(xStart, yStart);
        ctx.lineTo(xEnd, yEnd);
      }
    }
    ctx.stroke();

    // 4. Subtle edge vignette blending naturally into #09090b
    if (typeof ctx.createRadialGradient === 'function') {
      const cx = w * 0.5;
      const cy = hgt * 0.5;
      const innerR = Math.min(w, hgt) * 0.18;
      const outerR = Math.hypot(cx, cy) * 1.05;
      const vignette = ctx.createRadialGradient(cx, cy, innerR, cx, cy, outerR);
      vignette.addColorStop(0, 'rgba(9, 9, 11, 0)');
      vignette.addColorStop(0.62, 'rgba(9, 9, 11, 0.25)');
      vignette.addColorStop(1, 'rgba(9, 9, 11, 0.90)');
      ctx.fillStyle = vignette;
      ctx.fillRect(0, 0, w, hgt);
    }
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this._stopAnimation();
    this.activeCells.clear();

    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('pointermove', this._onPointerMove);
      window.removeEventListener('pointerdown', this._onPointerDown);
      window.removeEventListener('resize', this._onResize);
    }

    if (this._mediaQuery) {
      if (typeof this._mediaQuery.removeEventListener === 'function') {
        this._mediaQuery.removeEventListener('change', this._onMotionChange);
      } else if (typeof this._mediaQuery.removeListener === 'function') {
        this._mediaQuery.removeListener(this._onMotionChange);
      }
    }

    if (this.canvas && typeof this.canvas.remove === 'function') {
      this.canvas.remove();
    }

    if (LoginDiamondBackground._activeInstance === this) {
      LoginDiamondBackground._activeInstance = null;
    }
  }
}
