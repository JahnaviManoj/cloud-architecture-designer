// Preloaded with --import by offline-proof.mjs and verify-package.mjs. Any network attempt throws and
// is counted, so the proof fails loudly instead of silently going online.

import net from "node:net";
import tls from "node:tls";
import dns from "node:dns";
import http from "node:http";
import https from "node:https";

globalThis.__networkAttempts = [];

function block(name) {
    return function blocked() {
        globalThis.__networkAttempts.push(name);
        throw new Error(`Network access blocked during offline proof: ${name}`);
    };
}

net.connect = net.createConnection = block("net.connect");
net.Socket.prototype.connect = block("net.Socket.connect");
tls.connect = block("tls.connect");
// Binding a local server to 127.0.0.1 resolves that literal through dns.lookup; nothing leaves the machine,
// so loopback IP literals are allowed. Every other lookup is blocked.
const LOOPBACK = new Set(["127.0.0.1", "::1"]);
const realLookup = dns.lookup;
const blockedLookup = block("dns.lookup");
dns.lookup = function lookup(hostname, ...rest) {
    return LOOPBACK.has(hostname) ? realLookup.call(this, hostname, ...rest) : blockedLookup();
};
dns.promises.lookup = block("dns.promises.lookup");
http.request = http.get = block("http.request");
https.request = https.get = block("https.request");
globalThis.fetch = block("fetch");
