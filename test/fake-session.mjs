// A pretend Copilot chat session for tests and the Playwright harness.
// It has the two members the canvas uses, send() and on(), and records what
// was sent. Tests decide how the next send behaves and play session events.
// Only test code and scripts/harness.mjs create one; the extension never does.

export class FakeSession {
    /** Every send call: { prompt, mode }. */
    sent = [];
    /**
     * How the next sends behave:
     *   accept  returns a new message ID (default)
     *   busy    throws the host's "cannot run while the agent is active" error
     *   refuse  throws another error
     *   no-id   resolves without a message ID
     *   hang    never settles
     */
    mode = "accept";
    #listeners = new Set();
    #next = 1;

    async send({ prompt, mode }) {
        this.sent.push({ prompt, mode });
        switch (this.mode) {
            case "busy": throw new Error("Session cannot run while the agent is active.");
            case "refuse": throw new Error("The host refused the message.");
            case "no-id": return undefined;
            case "hang": return new Promise(() => {});
            default: return `m-${this.#next++}`;
        }
    }

    on(listener) {
        this.#listeners.add(listener);
        return () => this.#listeners.delete(listener);
    }

    /** Plays one session event to every listener, the way the SDK delivers it. */
    emit(type, data = {}, extra = {}) {
        for (const listener of [...this.#listeners]) listener({ type, data, ...extra });
    }

    /** The message ID returned by the most recent accepted send. */
    get lastMessageId() {
        return this.#next > 1 ? `m-${this.#next - 1}` : null;
    }

    reset() {
        this.sent = [];
        this.mode = "accept";
    }
}
