(() => {
  let audioContext = null;
  let audioResumeRequest = null;
  let wakeLock = null;
  let wakeLockRequest = null;
  let wakeLockEnabled = false;
  let titleFlashInterval = null;
  const pageTitle = document.title;
  const wakeLockButton = document.getElementById('keepScreenAwake');
  const wakeLockStatus = document.getElementById('guestWakeLockStatus');
  const notificationButton = document.getElementById('enablePhoneNotifications');
  const notificationStatus = document.getElementById('guestAlertStatus');

  function reportNotificationStatus(message, disabled = false) {
    if (notificationStatus) notificationStatus.textContent = message;
    if (notificationButton) notificationButton.disabled = disabled;
  }

  function updateNotificationControls() {
    if (!window.isSecureContext) {
      reportNotificationStatus('Phone notifications require a secure connection.', true);
    } else if (!('Notification' in window)) {
      reportNotificationStatus('Phone notifications are not supported by this browser.', true);
    } else if (Notification.permission === 'granted') {
      reportNotificationStatus('Phone alerts are enabled.', true);
      if (notificationButton) notificationButton.textContent = 'Phone alerts enabled';
    } else if (Notification.permission === 'denied') {
      reportNotificationStatus('Phone alerts are blocked in browser settings.', true);
      if (notificationButton) notificationButton.textContent = 'Phone alerts blocked';
    } else {
      reportNotificationStatus('Allow alerts while this page is open.');
    }
  }

  function updateWakeLockControls() {
    if (!wakeLockButton) return;
    if (!navigator.wakeLock || typeof navigator.wakeLock.request !== 'function') {
      wakeLockButton.disabled = true;
      wakeLockButton.textContent = 'Screen wake lock unavailable';
      wakeLockButton.setAttribute('aria-pressed', 'false');
      if (wakeLockStatus) wakeLockStatus.textContent = 'Use a supported browser on a secure connection.';
      return;
    }

    wakeLockButton.disabled = false;
    wakeLockButton.textContent = wakeLockEnabled ? 'Screen awake (tap to turn off)' : 'Keep screen awake';
    wakeLockButton.setAttribute('aria-pressed', String(wakeLockEnabled));
    if (wakeLockStatus) {
      wakeLockStatus.textContent = wakeLockEnabled
        ? 'Screen stays on while this page is visible.'
        : 'Optional kiosk setting.';
    }
  }

  function unlockAudio() {
    const AudioContextConstructor = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextConstructor) return Promise.resolve(false);
    if (!audioContext) audioContext = new AudioContextConstructor();
    if (audioContext.state === 'running') return Promise.resolve(true);
    if (audioContext.state === 'closed') return Promise.resolve(false);
    if (!audioResumeRequest) {
      audioResumeRequest = audioContext.resume()
        .then(() => audioContext.state === 'running')
        .finally(() => {
          audioResumeRequest = null;
        });
    }
    return audioResumeRequest;
  }

  async function requestWakeLock() {
    if (!wakeLockEnabled || !navigator.wakeLock || document.visibilityState !== 'visible' || wakeLock || wakeLockRequest) return false;

    try {
      wakeLockRequest = navigator.wakeLock.request('screen');
      const requestedLock = await wakeLockRequest;
      if (!wakeLockEnabled || document.visibilityState !== 'visible') {
        await requestedLock.release();
        return false;
      }
      wakeLock = requestedLock;
      requestedLock.addEventListener('release', () => {
        if (wakeLock === requestedLock) wakeLock = null;
      });
      return true;
    } catch (error) {
      console.warn('[guest alerts] Screen wake lock unavailable:', error);
      if (wakeLockEnabled && wakeLockStatus) {
        wakeLockStatus.textContent = 'Screen wake lock could not be acquired.';
      }
      return false;
    } finally {
      wakeLockRequest = null;
    }
  }

  function releaseWakeLock() {
    if (!wakeLock) return;
    const currentLock = wakeLock;
    wakeLock = null;
    currentLock.release().catch(error => {
      console.warn('[guest alerts] Could not release screen wake lock:', error);
    });
  }

  function activate() {
    unlockAudio().catch(error => {
      console.warn('[guest alerts] Audio could not be unlocked:', error);
    });
  }

  async function toggleWakeLock() {
    if (wakeLockEnabled) {
      wakeLockEnabled = false;
      releaseWakeLock();
      updateWakeLockControls();
      return;
    }

    wakeLockEnabled = true;
    if (!await requestWakeLock()) {
      wakeLockEnabled = false;
      updateWakeLockControls();
      if (wakeLockStatus) wakeLockStatus.textContent = 'Screen wake lock could not be acquired.';
      return;
    }
    updateWakeLockControls();
  }

  function playBeep(status) {
    if (!audioContext || audioContext.state === 'closed') return;
    if (audioContext.state !== 'running') {
      unlockAudio().then(isRunning => {
        if (isRunning) playBeep(status);
      }).catch(error => {
        console.warn('[guest alerts] Audio could not be resumed:', error);
      });
      return;
    }

    const now = audioContext.currentTime;
    const duration = status === 'ready' ? 0.22 : 0.34;
    const oscillator = audioContext.createOscillator();
    const gain = audioContext.createGain();
    oscillator.type = 'sine';
    oscillator.frequency.setValueAtTime(status === 'ready' ? 880 : 440, now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.18, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    oscillator.connect(gain);
    gain.connect(audioContext.destination);
    oscillator.start(now);
    oscillator.stop(now + duration);
  }

  function flashTitle(message) {
    if (titleFlashInterval) clearInterval(titleFlashInterval);
    let showAlertTitle = true;
    let flashesRemaining = 8;
    titleFlashInterval = setInterval(() => {
      document.title = showAlertTitle ? message : pageTitle;
      showAlertTitle = !showAlertTitle;
      flashesRemaining -= 1;
      if (flashesRemaining === 0) {
        clearInterval(titleFlashInterval);
        titleFlashInterval = null;
        document.title = pageTitle;
      }
    }, 650);
  }

  function showPhoneNotification(item, status) {
    if (!window.isSecureContext || !('Notification' in window) || Notification.permission !== 'granted') return;

    const isReady = status === 'ready';
    try {
      const notification = new Notification(
        isReady ? 'Your order is ready' : 'An order was canceled',
        {
          body: isReady
            ? `${item.name || 'Your item'} is ready to collect.`
            : `${item.name || 'An item'} was canceled.`,
          icon: './img/logo2.png',
          tag: `dinelink-order-${item.orderId}`
        }
      );
      notification.addEventListener('click', () => window.focus());
    } catch (error) {
      console.warn('[guest alerts] Phone notification could not be shown:', error);
    }
  }

  function handleOrderUpdate(previousItems, nextItems) {
    if (!Array.isArray(previousItems) || !Array.isArray(nextItems)) return;

    const previousStatuses = new Map(
      previousItems.map(item => [String(item.orderId), item.status])
    );
    const changes = nextItems.filter(item => {
      const previousStatus = previousStatuses.get(String(item.orderId));
      return previousStatus !== undefined &&
        previousStatus !== item.status &&
        (item.status === 'ready' || item.status === 'canceled');
    });
    if (changes.length === 0) return false;

    const signaledStatuses = new Set();
    changes.forEach(item => {
      if (!signaledStatuses.has(item.status)) {
        signaledStatuses.add(item.status);
        playBeep(item.status);
        const isReady = item.status === 'ready';
        flashTitle(isReady ? 'Order ready - DineLink' : 'Order canceled - DineLink');
        if (window.showNotification) {
          showNotification(
            isReady ? `${item.name || 'Your order'} is ready.` : `${item.name || 'An item'} was canceled.`,
            'info'
          );
        }
        if (typeof navigator.vibrate === 'function') {
          navigator.vibrate(isReady ? [150, 80, 150] : [300]);
        }
      }
      showPhoneNotification(item, item.status);
    });
    return true;
  }

  async function enablePhoneNotifications() {
    if (!window.isSecureContext || !('Notification' in window)) {
      updateNotificationControls();
      return;
    }

    try {
      await Notification.requestPermission();
      updateNotificationControls();
    } catch (error) {
      console.warn('[guest alerts] Notification permission could not be requested:', error);
      reportNotificationStatus('Could not request phone alerts. Check browser settings.', true);
    }
  }

  if (wakeLockButton) wakeLockButton.addEventListener('click', toggleWakeLock);
  if (notificationButton) {
    notificationButton.addEventListener('click', enablePhoneNotifications);
  }
  updateWakeLockControls();
  updateNotificationControls();

  window.addEventListener('pointerdown', activate, { once: true, capture: true });
  window.addEventListener('keydown', activate, { once: true, capture: true });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') requestWakeLock();
    else releaseWakeLock();
  });
  window.addEventListener('pagehide', releaseWakeLock);

  window.guestAlerts = { activate, handleOrderUpdate };
})();
