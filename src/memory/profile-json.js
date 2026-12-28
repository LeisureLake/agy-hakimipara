export function safeParseJsonArray(raw, maxLen = 12) {
    try {
        const parsed = JSON.parse(raw || '[]');
        return Array.isArray(parsed) ? parsed.slice(0, maxLen) : [];
    }
    catch {
        return [];
    }
}
export function safeParseJsonObj(raw) {
    try {
        const parsed = JSON.parse(raw || '{}');
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    }
    catch {
        return {};
    }
}
