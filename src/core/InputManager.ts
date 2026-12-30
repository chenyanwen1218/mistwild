import type { MovementInput, PlayerActionInput } from '../types/game';

export class InputManager {
  private keys = new Set<string>();
  private justPressed = new Set<string>();
  private mouseDown = false;
  private rightMouseDown = false;
  private leftJustPressed = false;
  private leftJustReleased = false;
  private rightJustPressed = false;
  private lookDeltaX = 0;
  private lookDeltaY = 0;
  private dragging = false;
  private pointerLocked = false;
  private photoMode = false;
  private canvas: HTMLCanvasElement | null = null;
  private enabled = false;

  private onKeyDownBound = (e: KeyboardEvent) => this.handleKeyDown(e);
  private onKeyUpBound = (e: KeyboardEvent) => this.handleKeyUp(e);
  private onMouseMoveBound = (e: MouseEvent) => this.handleMouseMove(e);
  private onMouseDownBound = (e: MouseEvent) => this.handleMouseDown(e);
  private onMouseUpBound = (e: MouseEvent) => this.handleMouseUp(e);
  private onContextMenuBound = (e: MouseEvent) => e.preventDefault();
  private onPointerLockChangeBound = () => {
    this.pointerLocked = document.pointerLockElement === this.canvas;
  };
  private onWheelBound = (e: WheelEvent) => {
    if (!this.enabled) return;
    if (Math.abs(e.deltaY) > 1) {
      this.justPressed.add(e.deltaY > 0 ? 'WheelDown' : 'WheelUp');
    }
  };

  attach(canvas: HTMLCanvasElement): void {
    this.canvas = canvas;
    window.addEventListener('keydown', this.onKeyDownBound);
    window.addEventListener('keyup', this.onKeyUpBound);
    window.addEventListener('mousemove', this.onMouseMoveBound);
    window.addEventListener('mousedown', this.onMouseDownBound);
    window.addEventListener('mouseup', this.onMouseUpBound);
    window.addEventListener('wheel', this.onWheelBound, { passive: true });
    canvas.addEventListener('contextmenu', this.onContextMenuBound);
    document.addEventListener('pointerlockchange', this.onPointerLockChangeBound);
  }

  setPhotoMode(active: boolean): void {
    this.photoMode = active;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.keys.clear();
      this.mouseDown = false;
      this.rightMouseDown = false;
      this.dragging = false;
    }
  }

  isPointerLocked(): boolean {
    return this.pointerLocked;
  }

  requestPointerLock(): void {
    if (this.canvas && document.pointerLockElement !== this.canvas) {
      try {
        const res = this.canvas.requestPointerLock() as unknown as Promise<void> | undefined;
        if (res && typeof res.catch === 'function') {
          res.catch(() => {
            /* Fallback drag-look works without pointer lock */
          });
        }
      } catch {
        /* Ignore pointer lock errors in automated contexts */
      }
    }
  }

  exitPointerLock(): void {
    if (document.pointerLockElement) {
      try {
        document.exitPointerLock();
      } catch {
        /* ignore */
      }
    }
  }

  private isTypingTarget(e: KeyboardEvent): boolean {
    const t = e.target as HTMLElement | null;
    if (!t) return false;
    const tag = t.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t.isContentEditable;
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (this.isTypingTarget(e)) return;
    const code = e.code;
    if (!this.keys.has(code)) {
      this.justPressed.add(code);
    }
    this.keys.add(code);
    if (code === 'Tab' || code === 'Space' || code.startsWith('Arrow')) {
      if (this.enabled || code === 'Tab') {
        e.preventDefault();
      }
    }
  }

  private handleKeyUp(e: KeyboardEvent): void {
    this.keys.delete(e.code);
  }

  private handleMouseMove(e: MouseEvent): void {
    if (!this.enabled) return;
    if (this.pointerLocked || this.dragging) {
      const dx = this.pointerLocked ? e.movementX : e.movementX || 0;
      const dy = this.pointerLocked ? e.movementY : e.movementY || 0;
      this.lookDeltaX += dx;
      this.lookDeltaY += dy;
    }
  }

  private handleMouseDown(e: MouseEvent): void {
    if (!this.enabled) return;
    const target = e.target as HTMLElement | null;
    if (target && target.closest('.ui-interactive')) return;

    if (this.canvas && !this.pointerLocked && !this.photoMode && e.button === 0) {
      // First click on canvas locks pointer ONLY — do NOT fire weapon/axe/arrow on lock click, and NEVER lock pointer in Photo Mode!
      this.requestPointerLock();
      this.dragging = true;
      return;
    }
    this.dragging = true;
    if (e.button === 0) {
      this.mouseDown = true;
      this.leftJustPressed = true;
    } else if (e.button === 2) {
      this.rightMouseDown = true;
      this.rightJustPressed = true;
    }
  }

  private handleMouseUp(e: MouseEvent): void {
    if (e.button === 0) {
      if (this.mouseDown) {
        this.leftJustReleased = true;
      }
      this.mouseDown = false;
      this.dragging = false;
    } else if (e.button === 2) {
      this.rightMouseDown = false;
    }
  }

  isDown(code: string): boolean {
    return this.keys.has(code);
  }

  consumeJustPressed(code: string): boolean {
    if (this.justPressed.has(code)) {
      this.justPressed.delete(code);
      return true;
    }
    return false;
  }

  getMovementInput(): MovementInput {
    const forward =
      (this.keys.has('KeyW') || this.keys.has('ArrowUp') ? 1 : 0) -
      (this.keys.has('KeyS') || this.keys.has('ArrowDown') ? 1 : 0);
    const right =
      (this.keys.has('KeyD') || this.keys.has('ArrowRight') ? 1 : 0) -
      (this.keys.has('KeyA') || this.keys.has('ArrowLeft') ? 1 : 0);
    const jump = this.keys.has('Space');
    const sprint = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
    const crouch = this.keys.has('KeyC') || this.keys.has('ControlLeft') || this.keys.has('ControlRight');
    return { forward, right, jump, sprint, crouch };
  }

  getLookDelta(): { dx: number; dy: number } {
    const dx = this.lookDeltaX;
    const dy = this.lookDeltaY;
    this.lookDeltaX = 0;
    this.lookDeltaY = 0;
    return { dx, dy };
  }

  getActionInput(bowEquipped: boolean, placingStructure: boolean): PlayerActionInput {
    const interactPressed = this.consumeJustPressed('KeyE');
    const toggleFirePressed = this.consumeJustPressed('KeyF');
    const rotatePressed = this.consumeJustPressed('KeyR');
    const cancelPressed =
      this.consumeJustPressed('KeyQ') || this.consumeJustPressed('Escape') || this.rightJustPressed;
    const placePressed = placingStructure && this.leftJustPressed;
    const bowDrawHeld = bowEquipped && this.mouseDown;
    const bowRelease = bowEquipped && this.leftJustReleased;
    const primaryPressed = !bowEquipped && !placingStructure && this.leftJustPressed;
    const primaryHeld = !bowEquipped && !placingStructure && this.mouseDown;

    return {
      interactPressed,
      toggleFirePressed,
      primaryPressed,
      primaryHeld,
      bowDrawHeld,
      bowRelease,
      placePressed,
      rotatePressed,
      cancelPressed,
    };
  }

  clearFrameEdges(): void {
    this.justPressed.clear();
    this.leftJustPressed = false;
    this.leftJustReleased = false;
    this.rightJustPressed = false;
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDownBound);
    window.removeEventListener('keyup', this.onKeyUpBound);
    window.removeEventListener('mousemove', this.onMouseMoveBound);
    window.removeEventListener('mousedown', this.onMouseDownBound);
    window.removeEventListener('mouseup', this.onMouseUpBound);
    window.removeEventListener('wheel', this.onWheelBound);
    if (this.canvas) {
      this.canvas.removeEventListener('contextmenu', this.onContextMenuBound);
    }
    document.removeEventListener('pointerlockchange', this.onPointerLockChangeBound);
  }
}
