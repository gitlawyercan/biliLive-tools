export class BiliResponseError extends Error {
    statusCode;
    code;
    path;
    method;
    rawResponse;
    constructor(message, options = {}) {
        super(message);
        this.name = "BiliResponseError";
        this.statusCode = options["statusCode"];
        this.code = this.statusCode;
        this.path = options["path"];
        this.method = options["method"];
        this.code = options["code"];
        this.rawResponse = options["rawResponse"];
        this.stack = new Error().stack;
    }
}
export class CancelError extends Error {
    code;
    constructor(message) {
        super(message);
        this.name = "CancelError";
        this.code = "ERR_CANCELED";
        this.stack = new Error().stack;
    }
}
