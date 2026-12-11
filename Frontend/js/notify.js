// Lightweight toast notification utility — injects styles and exposes showNotification
(function () {
  const MAX_VISIBLE = 4;

  // inject styles once
  if (!document.getElementById('notify-styles')) {
    const style = document.createElement('style');
    style.id = 'notify-styles';
    style.textContent = `
      #toastContainer {
        position: fixed;
        top: 80px;
        right: 20px;
        z-index: 9999;
        display: flex;
        flex-direction: column;
        align-items: flex-end;
        pointer-events: none;
      }
      .toast {
        position: absolute;
        pointer-events: auto;
        min-width: 220px;
        max-width: 340px;
        padding: 14px 20px;
        border-radius: 18px;
        color: #fff;
        font-weight: 700;
        backdrop-filter: blur(12px);
        -webkit-backdrop-filter: blur(12px);
        box-shadow: 0 8px 32px rgba(0,0,0,0.2);
        opacity: 0;
        transform: translateY(-20px) scale(0.9);
        transition: all 0.5s cubic-bezier(0.23, 1, 0.32, 1);
        cursor: pointer;
        border: 1px solid rgba(255,255,255,0.2);
      }
      .toast.visible {
        opacity: 1;
        transform: translateY(0) scale(1);
      }
      
      /* Stacking levels */
      .toast.stack-1 { transform: translateY(12px) scale(0.96); opacity: 0.8; z-index: 90; filter: blur(0.5px); }
      .toast.stack-2 { transform: translateY(24px) scale(0.92); opacity: 0.5; z-index: 80; filter: blur(1px); }
      .toast.stack-3 { transform: translateY(36px) scale(0.88); opacity: 0.2; z-index: 70; filter: blur(2px); }
      .toast.stack-out { opacity: 0; transform: translateY(48px) scale(0.8); pointer-events: none; }

      .toast-info { background: rgba(33, 150, 243, 0.95); }
      .toast-success { background: rgba(76, 175, 80, 0.95); }
      .toast-warn { background: rgba(255, 179, 0, 0.95); color: #222; border-color: rgba(0,0,0,0.1); }
      .toast-error { background: rgba(239, 83, 80, 0.95); }
      
      .toast:hover { transform: translateY(-5px) scale(1.02) !important; z-index: 9999; filter: none; opacity: 1; }
      @media (prefers-reduced-motion: reduce){ .toast{transition:none} }
    `;
    document.head.appendChild(style);
  }

  function ensureContainer() {
    let c = document.getElementById('toastContainer');
    if (!c) {
      c = document.createElement('div');
      c.id = 'toastContainer';
      document.body.appendChild(c);
    }
    return c;
  }

  function updateStackPositions(container) {
    const activeToasts = Array.from(container.children).filter(t => t.classList.contains('visible')).reverse();
    activeToasts.forEach((t, index) => {
      // index 0 is the newest (most recently added/active)
      t.classList.remove('stack-1', 'stack-2', 'stack-3', 'stack-out');
      if (index > 0 && index < MAX_VISIBLE) {
        t.classList.add(`stack-${index}`);
      } else if (index >= MAX_VISIBLE) {
        t.classList.add('stack-out');
        setTimeout(() => t.remove(), 500);
      }
    });
  }

  function showNotification(message, type = 'info', timeout = 3200) {
    try {
      const container = ensureContainer();
      const t = document.createElement('div');
      t.className = `toast toast-${type}`;
      t.textContent = message;
      container.appendChild(t);

      requestAnimationFrame(() => {
        t.classList.add('visible');
        updateStackPositions(container);
      });

      const remove = () => {
        if (!t.parentNode) return;
        t.classList.remove('visible');
        setTimeout(() => {
          t.remove();
          updateStackPositions(container);
        }, 500);
      };

      const timer = setTimeout(remove, timeout);
      t.addEventListener('click', () => {
        clearTimeout(timer);
        remove();
      });

      return t;
    } catch (e) {
      console.log('[notify] ', message);
    }
  }

  window.showNotification = showNotification;
})();
