document.getElementById('loginBtn').addEventListener('click', async function () {
  const username = document.getElementById('username').value.trim();
  const password = document.getElementById('password').value;
  const msg = document.getElementById('msg');
  msg.textContent = '';

  if (!username || !password) {
    msg.textContent = 'Please fill all fields';
    return;
  }

  try {
    const res = await fetch(getBackendUrl('/login'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      credentials: 'include',
      body: JSON.stringify({ username, password })
    });

    const data = await res.json();

    if (res.ok && data.success) {
      // Successful login
      sessionStorage.setItem('isAdmin', 'true');
      sessionStorage.setItem('adminUser', data.user.username);
      sessionStorage.setItem('adminToken', data.token);

      msg.style.color = 'var(--success)';
      msg.textContent = 'Login successful! Redirecting...';

      setTimeout(() => {
        window.location.href = 'adminDashboard.html';
      }, 1000);
    } else {
      msg.textContent = data.error || 'Invalid credentials';
    }
  } catch (err) {
    console.error('Login error', err);
    msg.textContent = 'Server connection failed';
  }
});
