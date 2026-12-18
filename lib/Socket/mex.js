

import { Boom } from '@hapi/boom';
import { getBinaryNodeChild, S_WHATSAPP_NET } from '../WABinary/index.js';

const wMexQuery = (variables, queryId, query, generateMessageTag) => {
    return query({
        tag: 'iq',
        attrs: {
            id: generateMessageTag(),
            type: 'get',
            to: S_WHATSAPP_NET,
            xmlns: 'w:mex'
        },
        content: [
            {
                tag: 'query',
                attrs: { query_id: queryId },
                content: Buffer.from(JSON.stringify({ variables }), 'utf-8')
            }
        ]
    });
};

// WhatsApp Compact Binary / JSON ප්‍රතිචාර දෙකම පිරිසිදු JSON object එකකට හරවන Parser එක
const parseMexResponseContent = (content, dataPath) => {
    const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
    const rawStr = buf.toString('utf8');

    // 1. සාමාන්‍ය JSON string එකක් නම් කෙලින්ම parse කරන්න
    try {
        return JSON.parse(rawStr);
    }
    catch {
        // මුලට හෝ අගට control characters ඇති JSON එකක් නම් '{' සිට '}' දක්වා වෙන් කර parse කරන්න
        const firstBrace = rawStr.indexOf('{');
        const lastBrace = rawStr.lastIndexOf('}');
        if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
            try {
                return JSON.parse(rawStr.slice(firstBrace, lastBrace + 1));
            }
            catch {
                // Binary parser එක වෙත යන්න
            }
        }
    }

    // 2. WhatsApp Compact Binary Format එක පිරිසිදුව විකේතනය (Decode) කිරීම
    const jidMatch = rawStr.match(/(\d{10,25}@newsletter)/);
    if (!jidMatch) {
        throw new SyntaxError(`Unable to parse MEX response: ${rawStr.slice(0, 60)}`);
    }

    const jid = jidMatch[1];

    // State (ACTIVE / SUSPENDED / GEOSUSPENDED)
    const stateMatch = rawStr.match(/\b(ACTIVE|SUSPENDED|GEOSUSPENDED|NON_EXISTENT)\b/);
    const state = stateMatch ? stateMatch[1] : 'ACTIVE';

    // Creation Time (10-digit Unix Timestamp) & Channel Name
    // Binary format: ACTIVE + [bytes] + 10-digit timestamp + Channel Name + [15-20 digit pic ID or /m1/v/ or description]
    let creationTime = '0';
    let channelName = '';
    const nameMatch = rawStr.match(/(?:ACTIVE|SUSPENDED|GEOSUSPENDED)[^\d]*(\d{10})([^\x00-\x1F]+?)(?=\d{15,20}\/(?:m1\/)?v\/|\/(?:m1\/)?v\/|\d{15,20}[A-Za-z0-9]{15,}|\*_|\*|$)/);
    if (nameMatch) {
        creationTime = nameMatch[1];
        channelName = nameMatch[2].trim();
    }

    // Picture Direct Path (/m1/v/t24/...?_nc_cat=102)
    // _nc_cat=<digits> වලින් image URL එක හරියටම අවසන් වන නිසා ඊට පසුව එන description එක ගෑවෙන්නේ නැත
    const picMatch = rawStr.match(/(\/(?:m1\/)?v\/[^\x00-\x1F]+?_nc_cat=\d+)/)
        || rawStr.match(/(\/(?:m1\/)?v\/[A-Za-z0-9_\-./?=&]+)/);
    const directPath = picMatch ? picMatch[1] : '';

    // Description (Picture URL එකේ _nc_cat=<digits> ට පසුව සිට Invite ID එකට පෙර 15-20 digit ID එක දක්වා)
    let description = '';
    if (directPath) {
        const afterPicIndex = rawStr.indexOf(directPath) + directPath.length;
        const afterPicStr = rawStr.slice(afterPicIndex);
        const descMatch = afterPicStr.match(/^([\s\S]+?)(?=\d{15,20}0029V|\d{15,20}[\x00-\x1F]|[\x00-\x08\x0E-\x1F])/);
        if (descMatch) {
            description = descMatch[1].trim();
        }
    }
    else if (channelName) {
        // Picture නැති channel එකක් නම් Name එකට පසුව ඇති text එක description ලෙස ගැනීම
        const afterNameIndex = rawStr.indexOf(channelName) + channelName.length;
        const afterNameStr = rawStr.slice(afterNameIndex);
        const descMatch = afterNameStr.match(/^([\s\S]+?)(?=\d{15,20}0029V|[\x00-\x08\x0E-\x1F])/);
        if (descMatch) {
            description = descMatch[1].trim();
        }
    }

    // Invite Code (0029V...)
    const inviteMatch = rawStr.match(/(0029V[A-Za-z0-9]{15,25})/);
    const inviteCode = inviteMatch ? inviteMatch[1] : '';

    // Subscribers Count (Invite code එකට පසුව, control character එකකට පෙර එන ඉලක්කම්)
    let subscribersCount = '0';
    if (inviteCode) {
        const subRegex = new RegExp(`${inviteCode}(\\d{1,12})(?=[\\x00-\\x1F])`);
        const subMatch = rawStr.match(subRegex);
        if (subMatch) {
            subscribersCount = subMatch[1];
        }
    }

    // Verification & Reaction Codes
    const verifyMatch = rawStr.match(/\b(VERIFIED|UNVERIFIED)\b/);
    const verification = verifyMatch ? verifyMatch[1] : 'UNVERIFIED';

    const reactMatch = rawStr.match(/\b(ALL|BASIC|NONE|BLOCKLIST)\b/);
    const reactionCodes = reactMatch ? reactMatch[1] : 'ALL';

    const roleMatch = rawStr.match(/\b(OWNER|ADMIN|SUBSCRIBER|GUEST)\b/);
    const role = roleMatch ? roleMatch[1] : undefined;

    // Baileys newsletterMetadata() බලාපොරොත්තු වන සම්මත JSON ව්‍යුහය
    const extractedObj = {
        id: jid,
        state: {
            type: state
        },
        thread_metadata: {
            name: {
                text: channelName
            },
            description: {
                text: description
            },
            invite: inviteCode,
            creation_time: creationTime,
            subscribers_count: subscribersCount,
            verification: verification,
            picture: directPath ? { direct_path: directPath } : null,
            preview: directPath ? { direct_path: directPath } : null,
            settings: {
                reaction_codes: {
                    value: reactionCodes
                }
            }
        },
        ...(role ? { viewer_metadata: { role } } : {})
    };

    return dataPath ? { data: { [dataPath]: extractedObj } } : { data: extractedObj };
};

export const executeWMexQuery = async (variables, queryId, dataPath, query, generateMessageTag) => {
    const result = await wMexQuery(variables, queryId, query, generateMessageTag);
    const child = getBinaryNodeChild(result, 'result');
    if (child?.content) {
        const data = parseMexResponseContent(child.content, dataPath);
        if (data.errors && data.errors.length > 0) {
            const errorMessages = data.errors.map((err) => err.message || 'Unknown error').join(', ');
            const firstError = data.errors[0];
            const errorCode = firstError.extensions?.error_code || 400;
            throw new Boom(`GraphQL server error: ${errorMessages}`, { statusCode: errorCode, data: firstError });
        }
        const response = dataPath ? data?.data?.[dataPath] : data?.data;
        if (typeof response !== 'undefined') {
            return response;
        }
    }
    const action = (dataPath || '').startsWith('xwa2_')
        ? dataPath.substring(5).replace(/_/g, ' ')
        : dataPath?.replace(/_/g, ' ');
    throw new Boom(`Failed to ${action}, unexpected response structure.`, { statusCode: 400, data: result });
};
//# sourceMappingURL=mex.js.map

/*
import { Boom } from '@hapi/boom';
import { getBinaryNodeChild, S_WHATSAPP_NET } from '../WABinary/index.js';
const wMexQuery = (variables, queryId, query, generateMessageTag) => {
    return query({
        tag: 'iq',
        attrs: {
            id: generateMessageTag(),
            type: 'get',
            to: S_WHATSAPP_NET,
            xmlns: 'w:mex'
        },
        content: [
            {
                tag: 'query',
                attrs: { query_id: queryId },
                content: Buffer.from(JSON.stringify({ variables }), 'utf-8')
            }
        ]
    });
};
export const executeWMexQuery = async (variables, queryId, dataPath, query, generateMessageTag) => {
    const result = await wMexQuery(variables, queryId, query, generateMessageTag);
    const child = getBinaryNodeChild(result, 'result');
    if (child?.content) {
        const data = JSON.parse(child.content.toString());
        if (data.errors && data.errors.length > 0) {
            const errorMessages = data.errors.map((err) => err.message || 'Unknown error').join(', ');
            const firstError = data.errors[0];
            const errorCode = firstError.extensions?.error_code || 400;
            throw new Boom(`GraphQL server error: ${errorMessages}`, { statusCode: errorCode, data: firstError });
        }
        const response = dataPath ? data?.data?.[dataPath] : data?.data;
        if (typeof response !== 'undefined') {
            return response;
        }
    }
    const action = (dataPath || '').startsWith('xwa2_')
        ? dataPath.substring(5).replace(/_/g, ' ')
        : dataPath?.replace(/_/g, ' ');
    throw new Boom(`Failed to ${action}, unexpected response structure.`, { statusCode: 400, data: result });
};

*/
//# sourceMappingURL=mex.js.map