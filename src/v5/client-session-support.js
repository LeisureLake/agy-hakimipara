// Only an explicit rejection proves a desktop mutation was not accepted.
// Lost acknowledgements and gateway failures must not trigger a second submission.
export function uncertainSubmission(endpoint, error) {
    if (endpoint.source !== 'explicit-host')
        return false;
    const status = isFields(error) ? Number(error.status) : 0;
    return ![400, 401, 403, 404, 405, 422, 429, 501].includes(status);
}
export function isPermissionFailure(error) {
    return isFields(error) && (error.status === 401 || error.status === 403 || error.code === 'PERMISSION_DENIED' || error.code === 'UNAUTHENTICATED');
}
export const DEFAULT_ONEBOT_SERVER = 'agy-hakimipara_onebot';
export function isFields(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
