const { GoogleGenerativeAI } = require("@google/generative-ai");


const genAI = new GoogleGenerativeAI(process.env.AI_API_KEY);

/**
 *
 * Keep only non-blank text parts of a content, as new objects.
 *
 * @param {JSON} content A chat history content
 * @returns cloned text parts (empty if content is malformed)
 */

function textPartsOf(content) {
    if (!content || typeof content !== 'object' || !Array.isArray(content.parts)) return [];

    return content.parts
        .filter(part => part && typeof part.text === 'string' && part.text.trim() !== '')
        .map(part => ({ text: part.text }));
}

/**
 *
 * Build a new text-only history the SDK accepts: complete, consecutive
 * user -> model pairs with at least one non-blank text part each.
 * Malformed contents, orphan turns and unsupported roles are dropped.
 * The input is never mutated.
 *
 * @param {JSON} chatHistory Chat history to normalize
 * @returns new normalized chat history
 */

function normalizeTextHistory(chatHistory) {
    if (!Array.isArray(chatHistory)) return [];

    const history = [];
    for (let i = 0; i < chatHistory.length - 1; i++) {
        const user = chatHistory[i];
        const model = chatHistory[i + 1];
        if (!user || user.role !== 'user' || !model || model.role !== 'model') continue;

        const userParts = textPartsOf(user);
        const modelParts = textPartsOf(model);
        if (userParts.length === 0 || modelParts.length === 0) continue;

        history.push(
            { role: 'user', parts: userParts },
            { role: 'model', parts: modelParts }
        );
        i++;
    }

    return history;
}

/**
 * 
 * Generate text-based response
 * 
 * @param {String} prompt The input for generate response
 * @param {JSON} chatHistory Chat history to provide context for the response
 * @returns result of response
 */

async function generativeAITextOnly(prompt, chatHistory) {

    // For text-only input, use the gemini-pro model
    try {
        if (typeof prompt !== 'string' || prompt.trim() === '') {
            console.error('Error: generativeAITextOnly prompt is empty.');
            return undefined;
        }

        const model = genAI.getGenerativeModel({ model: "gemini-pro"});
        // Pass a normalized copy, the SDK keeps and pushes onto this array.
        const chat = model.startChat({ history: normalizeTextHistory(chatHistory) });

        const result = await chat.sendMessage(prompt)
        const response = await result.response;
        if (response.blocked && response.safetyReason) {
            console.error(`[GoogleGenerativeAI Safety Error]: ${response.safetyReason}`);
        }

        const text = response.text();
        if (typeof text !== 'string' || text.trim() === '') {
            console.error('Error: generativeAITextOnly response is empty.');
            return undefined;
        }

        return text;
    } catch (err) {
        console.error('An error occurred in generativeAITextOnly:', err);
        return undefined;
    }
}


module.exports = { generativeAITextOnly, normalizeTextHistory }