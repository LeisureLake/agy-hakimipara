// 控制台（普通脚本）与 Node 请求端共用。只描述能力，不读取凭据或访问网络。
function createReasoningProviderLookup() {
    const providers = new Map([
        ['api.deepseek.com', 'DeepSeek'],
        ['api.openai.com', 'OpenAI'],
        ['openrouter.ai', 'OpenRouter'],
        ['dashscope.aliyuncs.com', '通义千问'],
        ['dashscope-intl.aliyuncs.com', '通义千问'],
        ['dashscope-us.aliyuncs.com', '通义千问'],
        ['open.bigmodel.cn', '智谱 GLM'],
        ['api.z.ai', '智谱 GLM'],
        ['api.siliconflow.cn', '硅基流动'],
        ['api.siliconflow.com', '硅基流动'],
        ['qianfan.baidubce.com', '百度千帆'],
        ['qianfan.bj.baidubce.com', '百度千帆'],
        ['ollama.com', 'Ollama'],
    ]);
    function provider(url) {
        try {
            const u = new URL(url);
            if (['localhost', '127.0.0.1', '[::1]'].includes(u.hostname) &&
                u.port === '11434' &&
                /^https?:$/.test(u.protocol))
                return 'Ollama';
            if (u.protocol === 'https:' && !u.port)
                return providers.get(u.hostname) || '';
        }
        catch {
            globalThis.noteFallback?.('external-reasoning:lookup:provider.URL');
        }
        return '';
    }
    return provider;
}
export const reasoningPolicy = (() => {
    const labels = {
        default: '服务商默认',
        off: '关闭',
        on: '开启',
        minimal: '极低',
        low: '低',
        medium: '中',
        high: '高',
        xhigh: '超高',
        max: '极高',
    };
    const formats = {
        auto: '自动识别',
        disabled: '不发送思考参数',
        openai: 'OpenAI · reasoning_effort',
        toggle: '智谱 · thinking.type',
        deepseek: 'DeepSeek · thinking + reasoning_effort',
        budget: '千问 · enable_thinking + thinking_budget',
        router: 'OpenRouter · reasoning',
    };
    const provider = createReasoningProviderLookup();
    const standard = ['low', 'medium', 'high'];
    const levels = ['minimal', ...standard, 'xhigh', 'max'];
    const dsLevels = ['off', 'low', 'high', 'max'];
    const switches = ['off', 'on'];
    const manual = {
        disabled: [],
        toggle: switches,
        budget: switches,
        deepseek: dsLevels,
        openai: ['off', ...levels],
        router: [...switches, ...levels],
    };
    function routerLevels(reasoning) {
        if (!reasoning || typeof reasoning !== 'object')
            return [];
        const reported = reasoning.supported_efforts;
        const allowed = reported === null ? levels : levels.filter((v) => Array.isArray(reported) && reported.includes(v));
        return [...(reasoning.mandatory === true ? [] : ['off']), ...(allowed.length ? allowed : ['on'])];
    }
    const deepSeekLevelModels = new Set(['deepseek-flash', 'deepseek-v4-flash', 'deepseek-v4-flash-vision-exp', 'deepseek-v4-pro']);
    function auto(name, id, reported) {
        if (name === 'DeepSeek') {
            if (deepSeekLevelModels.has(id))
                return ['deepseek', dsLevels];
        }
        else if (name === 'OpenAI') {
            const model = id.replace(/-\d{4}-\d\d-\d\d$/, '');
            if (/^(o1|o3|o3-mini|o4-mini)$/.test(model))
                return ['openai', standard];
            if (/^gpt-5(-mini|-nano)?$/.test(model))
                return ['openai', ['minimal', ...standard]];
            if (model === 'gpt-5.1')
                return ['openai', ['off', ...standard]];
            if (/^gpt-5\.(2|4|5)(-mini|-nano)?$/.test(model))
                return ['openai', ['off', ...standard, 'xhigh']];
        }
        else if (name === '通义千问') {
            if (/^qwen(4-(max|35b-a3b)|3\.[5678]-(plus|flash|max|\d+b(-a\d+b)?)|3-\d+(\.\d+)?b(-a\d+b)?|-(plus|flash|turbo))(-latest|-\d{4}-\d\d-\d\d)?$/.test(id) &&
                id !== 'qwen3.7-max-2026-05-17')
                return ['budget', switches];
            if (/^qwen3-.*-thinking(-2507)?$/.test(id))
                return ['budgetOnly', ['on']];
        }
        else if (name === '智谱 GLM') {
            if (/^glm-5\.[34](-flashx?)?$/.test(id))
                return ['deepseek', ['low', 'high', 'max']];
            if (id === 'glm-5.2')
                return ['deepseek', ['off', 'high', 'max']];
            if (/^glm-(4\.[567]v?|5(\.1|v)?)(-flashx?|-airx?|-turbo)?$/.test(id))
                return ['toggle', switches];
        }
        else if (name === '百度千帆') {
            if (id === 'ernie-5.1')
                return ['budget', switches];
            if (id === 'ernie-5.5-flash-preview')
                return ['deepseek', ['off', ...standard]];
            if (id === 'ernie-light-dt-1.0')
                return ['deepseek', dsLevels];
            if (/^deepseek-v4(\.1-flash|-pro)(-\d{4})?$/.test(id))
                return ['deepseek', ['off', 'high', 'max']];
            if (/^glm-5(\.[12])?$/.test(id))
                return ['toggle', switches];
        }
        else if (name === '硅基流动') {
            if (/^(pro\/deepseek-ai\/deepseek-v4|deepseek-ai\/deepseek-v4-flash|pro\/zai-org\/glm-5\.2)$/.test(id))
                return ['switchEffort', ['off', 'high', 'max']];
            if (/^(pro\/)?(qwen\/qwen3(-|\.5-)\d+(\.\d+)?b(-a\d+b)?|deepseek-ai\/deepseek-v3\.2)$/.test(id))
                return ['budget', switches];
            if (/^(pro\/)?deepseek-ai\/deepseek-r1$/.test(id))
                return ['budgetOnly', ['on']];
        }
        else if (name === 'OpenRouter') {
            if (Array.isArray(reported))
                return ['router', [...switches, ...levels].filter((v) => reported.includes(v))];
            if (/^openai\/(o[13](-mini)?|o4-mini|gpt-5(\.[1245])?(-mini|-nano)?)$/.test(id))
                return ['router', auto('OpenAI', id.slice(7))[1]];
            if (/^deepseek\/deepseek-v4(-flash|-pro)?$/.test(id))
                return ['router', ['off', ...standard]];
        }
        else if (name === 'Ollama') {
            if (/^gpt-oss(:|$)/.test(id))
                return ['openai', standard];
            if (/^qwen3(:|$)/.test(id) && !/instruct|thinking/.test(id))
                return ['ollama', switches];
        }
        return ['disabled', []];
    }
    function resolve(cfg, model = cfg.openaiModel) {
        const name = provider(cfg.openaiBaseUrl);
        const id = String(model || '')
            .trim()
            .toLowerCase();
        const pref = model === cfg.openaiModel ? cfg.openaiReasoning || {} : {};
        const format = typeof pref.format === 'string' && Object.hasOwn(formats, pref.format) ? pref.format : 'auto';
        const [protocol, choices] = format === 'auto' ? auto(name, id, pref.reported) : [format, manual[format]];
        const raw = pref.effort ?? (name === 'DeepSeek' ? cfg.deepseekEffort : undefined);
        const effort = raw !== undefined && choices.includes(raw) ? raw : 'default';
        const budgetMode = protocol === 'budget' || protocol === 'budgetOnly';
        const min = name === '硅基流动' ? 128 : name === '百度千帆' ? 100 : 1;
        const max = name === '硅基流动' ? 32768 : name === '百度千帆' ? 16384 : 131072;
        const budget = budgetMode &&
            effort === 'on' &&
            typeof pref.budget === 'number' &&
            Number.isInteger(pref.budget) &&
            pref.budget >= min &&
            pref.budget <= max
            ? pref.budget
            : null;
        const vision = name !== 'DeepSeek' || ['deepseek-flash', 'deepseek-v4-flash', 'deepseek-v4-flash-vision-exp'].includes(id);
        const label = choices.length ? (budget ? `开启 · ${budget} tokens` : labels[effort]) : '';
        return { name, format, protocol, choices, effort, budgetMode, budget, min, max, vision, label };
    }
    return Object.freeze({ provider, resolve, routerLevels, labels, formats });
})();
