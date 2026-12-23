// Preloaded by the web container (Dockerfile CMD: node --require ./limit-requests.cjs server.js), shared by the Ocean
// apps: keep the copies the same. No page, API call or sign-in comes near these limits. They are applied here, before
// Next.js, so that they hold on every route and from the first request on.
// eslint-disable-next-line @typescript-eslint/no-require-imports -- preloaded with --require before server.js, so CommonJS
const { Server } = require("node:http");

const MAX_PARAMETERS = 100;
/** For `application/x-www-form-urlencoded` only: a form with files or a Server Action is multipart. */
const MAX_FORM_BYTES = 16 * 1024;

/** @param {string} url */
function tooManyParameters(url) {
  let found = 1;
  for (let at = url.indexOf("&"); at !== -1; at = url.indexOf("&", at + 1)) if (++found > MAX_PARAMETERS) return true;
  return false;
}

/** Ends a form that sends more than it may, also one that never said how much is coming. */
function countForm(request) {
  const push = request.push;
  let size = 0;
  request.push = function (chunk) {
    size += chunk?.length ?? 0;
    if (size <= MAX_FORM_BYTES) return push.apply(this, arguments);
    request.destroy();
    return false;
  };
}

const refuse = (response, status, text) => {
  response.writeHead(status, { "Content-Type": "text/plain", "Cache-Control": "no-store", Connection: "close" }).end(text);
  return true;
};

// These come with a bare socket instead of a response. Next.js takes them all and leaves the socket open for ever when no
// route answers; the apps have no use for either (Hydrophone's relay is a server of its own, without this file).
const refuseSocket = (socket) => {
  socket.on("error", () => {});
  socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n", () => socket.destroy());
  return true;
};

const emit = Server.prototype.emit;
Server.prototype.emit = function (event, request, response) {
  if (event === "upgrade" || event === "connect") return refuseSocket(response);
  if (event === "request" || event === "checkContinue") {
    if (tooManyParameters(request.url)) return refuse(response, 414, "Too many parameters");
    if (request.headers["content-type"]?.toLowerCase().includes("x-www-form-urlencoded")) {
      if (Number(request.headers["content-length"]) > MAX_FORM_BYTES) return refuse(response, 413, "The form is too large");
      countForm(request);
    }
  }
  return emit.apply(this, arguments);
};

module.exports = { MAX_PARAMETERS, MAX_FORM_BYTES };
