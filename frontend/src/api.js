import { getUser } from "./auth.js";
import { createServerReadiness } from "./serverReadiness.js";
import { resolveApiBase } from "./apiBase.js";

const base = resolveApiBase(import.meta.env);
export const ensureServerReady = createServerReadiness(base);

function getToken() {
  return getUser()?.token ?? null;
}

async function request(path, { method = "GET", body, timeoutMs, signal } = {}) {
  const token = getToken();
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { ...(body instanceof FormData ? {} : { "Content-Type": "application/json" }), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
    ...(timeoutMs || signal ? { signal: timeoutMs
      ? signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs)
      : signal } : {}),
  });
  const raw = await response.text();
  let data = {};
  try { data = raw ? JSON.parse(raw) : {}; } catch { data = { error: raw }; }
  if (!response.ok) {
    const detail = typeof data.error === "string" ? data.error : JSON.stringify(data.error);
    const error = new Error(data.message || detail || `Request failed (${response.status})`);
    error.status = response.status;
    throw error;
  }
  return data;
}

async function authenticate(path, body) {
  await ensureServerReady();
  let user;
  try {
    user = await request(path, { method: "POST", body, timeoutMs: 30000 });
  } catch (error) {
    if (error.status) throw error;
    throw new Error("Could not connect to the server. Check your connection and try again.");
  }
  if (typeof user?.token !== "string" || !user.token) {
    throw new Error("The server returned an unexpected sign-in response. Please try again.");
  }
  return user;
}

export function login(name, password, remember = false) {
  return authenticate("/api/auth/login", { name, password, ...(remember ? { remember: true } : {}) });
}

export function register(name, password, inviteCode = "") {
  return authenticate("/api/auth/register", { name, password, inviteCode: inviteCode || undefined });
}

export function changePassword(currentPassword, newPassword, confirmPassword) {
  return request("/api/auth/password", {
    method: "PATCH",
    body: { currentPassword, newPassword, confirmPassword },
  });
}

export function updateAvatar(avatarUrl) {
  return request("/api/auth/avatar", { method: "PATCH", body: { avatarUrl } });
}

export async function loadTrip(tripId) {
  const data = await request(`/api/trip?tripId=${tripId}&allScheduleDays=1`);
  return {
    id: data.id,
    trip: data.trip,
    canInvite: Boolean(data.canInvite),
    canTranslate: data.canTranslate ?? (data.role === "owner"),
    membershipRole: data.role,
  };
}

export async function saveTrip(tripId, trip, base) {
  try {
    return await request(`/api/trip?tripId=${tripId}&allScheduleDays=1`, {
      method: "PATCH",
      body: { base, trip },
    });
  } catch (error) {
    if (error.status !== 404 || !/Cannot PATCH/i.test(error.message)) throw error;
    const result = await request(`/api/trip?tripId=${tripId}&allScheduleDays=1`, {
      method: "PUT",
      body: trip,
    });
    return { ...result, trip: result.trip ?? trip };
  }
}

export function loadExchangeRate(from, to) {
  const query = new URLSearchParams({ from, to });
  return request(`/api/exchange-rate?${query}`);
}

export async function loadTrips() {
  const data = await request("/api/trips");
  return { trips: data.trips, canCreate: Boolean(data.canCreate), canManage: Boolean(data.canManage), activeTripId: data.activeTripId ?? null };
}

export function createTrip(trip) {
  return request("/api/trips", { method: "POST", body: trip });
}

export function deleteTrip(tripId) {
  return request(`/api/trips/${tripId}`, { method: "DELETE" });
}

export function selectActiveTrip(tripId) {
  return request("/api/trips/active", { method: "PATCH", body: { tripId } });
}

export async function loadMembers(tripId) {
  const data = await request(`/api/trip/members?tripId=${tripId}`);
  return data.members;
}

export async function createInvite(tripId) {
  return request("/api/trip/invites", { method: "POST", body: { tripId } });
}

export async function loadAdminUsers() {
  const data = await request("/api/admin/users");
  return data.users;
}

export async function loadAdminOverview() {
  const data = await request("/api/manage/overview");
  return { users: data.users, groups: data.groups, isAdmin: Boolean(data.isAdmin) };
}

export function createAdminUser(name, password) {
  return request("/api/admin/users", { method: "POST", body: { name, password } });
}

export function resetUserPassword(id, password) {
  return request(`/api/admin/users/${id}/password`, { method: "PATCH", body: { password } });
}

export function addUserToGroup(userId, groupId) {
  return request(`/api/manage/groups/${groupId}/users/${userId}`, { method: "POST" });
}

export function removeUserFromGroup(userId, groupId) {
  return request(`/api/manage/groups/${groupId}/users/${userId}`, { method: "DELETE" });
}

export function deleteAdminUser(id) {
  return request(`/api/admin/users/${id}`, { method: "DELETE" });
}

export function loadShoppingPhotos(tripId) {
  return request(`/api/trip/photos?tripId=${tripId}`);
}
export function uploadShoppingPhoto(tripId, file, item, create = false) {
  const body = new FormData();
  body.append("image", file);
  body.append("item", JSON.stringify(item));
  body.append("create", String(create));
  return request(`/api/trip/photos?tripId=${tripId}`, { method: "POST", body });
}

export function deleteShoppingItem(tripId, itemId, photoId) {
  return request(`/api/trip/photos/shopping/${encodeURIComponent(itemId)}?tripId=${tripId}`, { method: "DELETE", body: { photoId } });
}

export function loadReceipts(tripId, attachments = true) {
  return request("/api/trip/receipts?" + new URLSearchParams({ tripId, attachments: attachments ? "1" : "0" }));
}

export function uploadReceipt(tripId, file, details) {
  const body = new FormData();
  body.append("receipt", file);
  body.append("details", JSON.stringify(details));
  return request("/api/trip/receipts?" + new URLSearchParams({ tripId }), { method: "POST", body });
}

export function editReceipt(tripId, id, details) {
  return request("/api/trip/receipts/" + encodeURIComponent(id) + "?" + new URLSearchParams({ tripId }), {
    method: "PATCH", body: details,
  });
}

export function deleteReceipt(tripId, id) {
  return request("/api/trip/receipts/" + encodeURIComponent(id) + "?" + new URLSearchParams({ tripId }), {
    method: "DELETE",
  });
}

export function translationStatus(tripId) {
  return request(`/api/trip/translation?tripId=${tripId}`, { timeoutMs: 30000 });
}

export function scanTranslationPhoto(tripId, language, image, signal) {
  return request(`/api/trip/translation/photo?tripId=${tripId}`, {
    method: "POST", body: { language, image }, timeoutMs: 25000, signal,
  });
}

export function translateLines(tripId, from, to, lines, signal) {
  return request(`/api/trip/translation?tripId=${tripId}`, {
    method: "POST", body: { from, to, lines }, timeoutMs: 25000, signal,
  });
}

export function loadAvatar() { return request("/api/auth/avatar"); }
