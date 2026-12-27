/**
 * profile.js — the signed-in user's name, job title and photo in the header
 * (identical across every spoke).
 *
 * The name shows at once, from the ID token. Job title and photo come from
 * Microsoft Graph, using the token AuthWeb sent along with the app's own, so
 * there is no extra redirect. They are loaded once per app and saved with the
 * session (spoke.js), so sign-out deletes them too.
 */

const GRAPH_ME_URL = 'https://graph.microsoft.com/v1.0/me';

/** "Sam Lee" -> "SL" */
function getInitials(name) {
    const words = name.split(/\s+/).filter((word) => /^\p{L}/u.test(word)); // skips "(Contractor)"
    const chosen = words.length > 1 ? [words[0], words[words.length - 1]] : words;
    return chosen.map((word) => Array.from(word)[0].toUpperCase()).join('') || '?';
}

/** @param {{name: string, title?: string, photo?: string|null}} profile */
function renderProfile({ name, title, photo }) {
    document.getElementById('profile-name').textContent = name;

    const titleEl = document.getElementById('profile-title');
    titleEl.textContent = title || '';
    titleEl.classList.toggle('d-none', !title);

    const photoEl = document.getElementById('profile-photo');
    const initialsEl = document.getElementById('profile-initials');
    if (photo) photoEl.src = photo;
    photoEl.classList.toggle('d-none', !photo);
    initialsEl.textContent = getInitials(name);
    initialsEl.classList.toggle('d-none', Boolean(photo));

    document.getElementById('profile').classList.remove('d-none');
}

/** @returns {Promise<string|null>} the photo as a data: URL, or null if the user has none */
async function fetchPhoto(accessToken) {
    try {
        const response = await callApi('GET', `${GRAPH_ME_URL}/photos/96x96/$value`, accessToken);
        const type = response.headers.get('content-type') || '';
        if (!type.startsWith('image/')) throw new Error(`Unexpected photo type: ${type}`);
        const bytes = new Uint8Array(await response.arrayBuffer());
        return `data:${type};base64,${btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''))}`;
    } catch (error) {
        if (error.status === 404) return null;
        throw error;
    }
}

/**
 * Never blocks or breaks the page: whatever can't be loaded is left out, and
 * tried again on the next page load.
 * @param {Object} entry - the app's own token entry (spoke.js)
 */
async function showProfile(entry) {
    const saved = getSavedProfile();
    if (saved) {
        renderProfile(saved);
        return;
    }

    const idToken = entry.idToken && decodeJwtParts(entry.idToken);
    const profile = { name: (idToken && idToken.payload.name) || entry.username || 'BlueFlames user' };
    renderProfile(profile);

    const token = getCachedToken('graphMe');
    if (!token) return;

    const sessionId = getActiveSessionId();
    const [details, photo] = await Promise.allSettled([
        callApi('GET', `${GRAPH_ME_URL}?$select=displayName,jobTitle`, token.accessToken),
        fetchPhoto(token.accessToken),
    ]);
    // Someone else may have signed in while Graph was answering.
    if (!sessionId || getActiveSessionId() !== sessionId) return;

    if (details.status === 'fulfilled') {
        profile.name = details.value.displayName || profile.name;
        profile.title = details.value.jobTitle;
    }
    if (photo.status === 'fulfilled') profile.photo = photo.value;
    renderProfile(profile);

    const failed = [details, photo].find((result) => result.status === 'rejected');
    if (failed) console.warn('Could not load the full profile:', failed.reason.message);
    else saveProfile(profile);
}
