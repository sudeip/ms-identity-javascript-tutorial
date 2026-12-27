/**
 *  Execute a fetch request with the given options
 * @param {string} method: GET, POST, PUT, DELETE
 * @param {String} endpoint: The endpoint to call
 * @param {Object} data: The data to send to the endpoint, if any
 * @returns response body, or the raw response if it is not JSON
 * @throws {Error} on any non-2xx status, so an error is never displayed as data
 */
function callApi(method, endpoint, token, data = null) {
    const headers = new Headers();
    const bearer = `Bearer ${token}`;

    headers.append('Authorization', bearer);

    if (data) {
        headers.append('Content-Type', 'application/json');
    }

    const options = {
        method: method,
        headers: headers,
        body: data ? JSON.stringify(data) : null,
    };

    return fetch(endpoint, options).then(async (response) => {
        const contentType = response.headers.get('content-type') || '';
        const body = contentType.includes('application/json') ? await response.json() : null;

        if (!response.ok) {
            // Our APIs send { error: 'text' }; Microsoft Graph sends { error: { message } }.
            const detail = body && body.error && (body.error.message || body.error);
            const reason = { 401: 'Your sign-in was not accepted', 403: "You don't have permission" }[response.status] || 'The request failed';
            const error = new Error(`${reason} (${response.status}${typeof detail === 'string' ? `: ${detail}` : ''})`);
            error.status = response.status;
            throw error;
        }
        return body === null ? response : body;
    });
}
