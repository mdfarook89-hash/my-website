// auth.js – simple multi‑user authentication using localStorage + SHA‑256

const USERS_KEY = 'pos_users';
const CURRENT_KEY = 'pos_current_user';

// Default admin user if none exist
function ensureDefaultUser() {
  if (!localStorage.getItem(USERS_KEY)) {
    const defaultUsers = [{
      username: 'admin',
      // pre‑computed hash for 'admin123' (we'll compute on first login)
      passwordHash: null
    }];
    localStorage.setItem(USERS_KEY, JSON.stringify(defaultUsers));
  }
}

// SHA‑256 hash helper
async function sha256(message) {
  const encoder = new TextEncoder();
  const data = encoder.encode(message);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

// Register a new user
async function registerUser(username, password) {
  ensureDefaultUser();
  const users = JSON.parse(localStorage.getItem(USERS_KEY));
  if (users.find(u => u.username === username)) {
    throw new Error('Username already exists');
  }
  const hash = await sha256(password);
  users.push({ username, passwordHash: hash });
  localStorage.setItem(USERS_KEY, JSON.stringify(users));
}

// Login
async function login(username, password) {
  ensureDefaultUser();
  const users = JSON.parse(localStorage.getItem(USERS_KEY));
  const user = users.find(u => u.username === username);
  if (!user) return false;

  // If no stored hash yet (e.g., default admin), compute and store
  if (!user.passwordHash) {
    user.passwordHash = await sha256(password);
    localStorage.setItem(USERS_KEY, JSON.stringify(users));
  }

  const inputHash = await sha256(password);
  if (inputHash === user.passwordHash) {
    localStorage.setItem(CURRENT_KEY, JSON.stringify({ username }));
    return true;
  }
  return false;
}

// Logout
function logout() {
  localStorage.removeItem(CURRENT_KEY);
  window.location.href = 'auth.html';
}

// Get current user (returns object or null)
function getCurrentUser() {
  const data = localStorage.getItem(CURRENT_KEY);
  return data ? JSON.parse(data) : null;
}

// Require authentication – call on page load; redirects to auth.html if not logged in
function requireAuth() {
  const user = getCurrentUser();
  if (!user) {
    // Preserve intended destination
    const redirect = encodeURIComponent(window.location.pathname.split('/').pop());
    window.location.href = `auth.html?redirect=${redirect}`;
  }
}

// Expose to global scope
window.login = login;
window.logout = logout;
window.registerUser = registerUser;
window.getCurrentUser = getCurrentUser;
window.requireAuth = requireAuth;
