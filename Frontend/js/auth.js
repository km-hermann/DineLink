// auth.js
(function () {
    const isLoginPage = window.location.pathname.includes('login.html');
    const token = sessionStorage.getItem('adminToken');

    async function verifySession() {
        if (!token) {
            if (!isLoginPage) window.location.replace('login.html');
            return;
        }

        try {
            const res = await fetch(getBackendUrl('/auth/me'), {
                headers: { 'Authorization': `Bearer ${token}` },
                credentials: 'include'
            });
            if (!res.ok) throw new Error('Invalid staff session');
            const data = await res.json();
            if (!data.authenticated) throw new Error('Invalid staff session');

            sessionStorage.setItem('isAdmin', 'true');
            sessionStorage.setItem('adminUser', data.user.username);
            if (isLoginPage) window.location.replace('adminDashboard.html');
        } catch (err) {
            sessionStorage.removeItem('adminToken');
            sessionStorage.removeItem('isAdmin');
            sessionStorage.removeItem('adminUser');
            if (!isLoginPage) window.location.replace('login.html');
        }
    }

    verifySession();
})();

function logout() {
    const token = sessionStorage.getItem('adminToken');
    fetch(getBackendUrl('/logout'), {
        method: 'POST',
        headers: token ? { 'Authorization': `Bearer ${token}` } : {},
        credentials: 'include'
    }).finally(() => {
        sessionStorage.removeItem('adminToken');
        sessionStorage.removeItem('isAdmin');
        sessionStorage.removeItem('adminUser');
        window.location.href = 'login.html';
    });
}
