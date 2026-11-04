// Preloaded with --import by offline-proof.mjs. Any network attempt throws and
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
dns.lookup = block("dns.lookup");
dns.promises.lookup = block("dns.promises.lookup");
http.request = http.get = block("http.request");
https.request = https.get = block("https.request");
globalThis.fetch = block("fetch");
