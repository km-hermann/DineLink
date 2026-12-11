// auth.js
(function () {
    const token = sessionStorage.getItem('adminToken');
    const isAdmin = sessionStorage.getItem('isAdmin');

    // Basic check: if no token or not admin, redirect to login
    // Use path check to avoid redirect loops on login.html
    const isLoginPage = window.location.pathname.includes('login.html');

    if (!isLoginPage && (!token || isAdmin !== 'true')) {
        console.warn('[Auth] No valid session found. Redirecting to login.');
        window.location.href = 'login.html';
    } else if (isLoginPage && token && isAdmin === 'true') {
        // If already logged in and on login page, go to dashboard
        window.location.href = 'adminDashboard.html';
    }
})();

function logout() {
    sessionStorage.removeItem('adminToken');
    sessionStorage.removeItem('isAdmin');
    sessionStorage.removeItem('adminUser');
    window.location.href = 'login.html';
}
