import crypto from "node:crypto";
import { BaseRequest } from "../base/index.js";
import { md5, parseSetCookie } from "../utils/index.js";
import { TypedEmitter } from "tiny-typed-emitter";
const CORRESPOND_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDLgd2OAkcGVtoE3ThUREbio0Eg
Uc/prcajMKXvkCKFCWhJYJcLkcM2DKKcSeFpD/j6Boy538YXnR6VhcuUJOhH2x71
nzPjfdTcqMz7djHum0qSZA0AyCBDABUqCrfNgCiJ00Ra7GmRj+YCK1NJEuewlb40
JNrRuoEUXpabUzGB8QIDAQAB
-----END PUBLIC KEY-----`;
/**
 * TV扫码登录
 */
export class TvQrcodeLogin extends BaseRequest {
    appkey = "4409e2ce8ffd12b8";
    secretKey = "59b43e04ad6965f34319062b478f83dd";
    timmer = null;
    emitter = new TypedEmitter();
    on;
    once;
    off;
    interval = 2000;
    constructor() {
        super(undefined, {
            headers: {
                "Content-Type": "application/x-www-form-urlencoded",
                cookie: null,
            },
        });
        this.on = this.emitter.on.bind(this.emitter);
        this.once = this.emitter.once.bind(this.emitter);
        this.off = this.emitter.off.bind(this.emitter);
    }
    /**
     * 获取登录二维码
     */
    async getQrcode() {
        const params = {
            appkey: this.appkey,
            local_id: "0",
            ts: Math.floor(Date.now() / 1000),
        };
        params.sign = this.generateSign(params);
        return this.request.post("http://passport.bilibili.com/x/passport-tv-login/qrcode/auth_code", params);
    }
    /**
     * 轮询二维码状态
     * @param auth_code
     */
    async poll(auth_code) {
        const params = {
            appkey: this.appkey,
            auth_code: auth_code,
            local_id: "0",
            ts: Math.floor(Date.now() / 1000),
        };
        params.sign = this.generateSign(params);
        const res = await this.request.post("http://passport.bilibili.com/x/passport-tv-login/qrcode/poll", params, {
            extra: {
                rawResponse: true,
            },
        });
        return res.data;
    }
    async login() {
        const data = await this.getQrcode();
        const auth_code = data.auth_code;
        this.emitter.emit("start" /* Event.start */);
        let count = 0;
        const timer = setInterval(async () => {
            const response = await this.poll(auth_code);
            if (response.code === 0) {
                this.emitter.emit("completed" /* Event.completed */, response);
                this.emitter.emit("end" /* Event.end */, response);
                clearInterval(timer);
                this.removeAllListeners();
            }
            else if (response.code === 86038) {
                this.emitter.emit("end" /* Event.end */, response);
                this.emitter.emit("error" /* Event.error */, response);
                clearInterval(timer);
                this.removeAllListeners();
            }
            else if (response.code === 86039 || response.code === 86090) {
                this.emitter.emit("scan" /* Event.scan */, response);
            }
            else {
                this.emitter.emit("end" /* Event.end */, response);
                this.emitter.emit("error" /* Event.error */, response);
                clearInterval(timer);
                this.removeAllListeners();
            }
            count++;
            if (count > 180) {
                this.emitter.emit("end" /* Event.end */, {
                    code: 86038,
                    message: "二维码已失效",
                    ttl: 1,
                    data: null,
                });
                this.emitter.emit("error" /* Event.error */, {
                    code: 86038,
                    message: "二维码已失效",
                    ttl: 1,
                    data: null,
                });
                clearInterval(timer);
                this.emitter.emit("end" /* Event.end */, response);
            }
        }, this.interval);
        this.timmer = timer;
        return data.url;
    }
    async refresh(access_key, refresh_token) {
        const params = {
            access_key: access_key,
            appkey: this.appkey,
            refresh_token: refresh_token,
            ts: Math.floor(Date.now() / 1000),
        };
        params.sign = this.generateSign(params);
        return this.request.post("https://passport.bilibili.com/api/v2/oauth2/refresh_token", params);
    }
    /**
     * 中断任务，并清除所有监听器
     */
    interrupt() {
        clearInterval(this.timmer);
        this.removeAllListeners();
    }
    // /**
    //  * 监听事件
    //  */
    // on(event: keyof TvEmitterEvents, callback: (response: any) => void) {
    //   this.emitter.on(event, callback);
    // }
    // /**
    //  * 监听事件，只触发一次
    //  */
    // once(event: keyof TvEmitterEvents, callback: (response: any) => void) {
    //   this.emitter.once(event, callback);
    // }
    // /**
    //  * 移除监听事件
    //  */
    // off(event: keyof TvEmitterEvents, callback: (response: any) => void) {
    //   this.emitter.off(event, callback);
    // }
    /**
     * 移除所有监听事件
     */
    removeAllListeners(event) {
        if (event) {
            this.emitter.removeAllListeners(event);
        }
        else {
            this.emitter.removeAllListeners();
        }
    }
    /**
     * 生成签名
     * @param params 签名参数
     */
    generateSign(params) {
        const queryString = Object.keys(params)
            .map(key => `${key}=${params[key]}`)
            .join("&");
        const signString = `${queryString}${this.secretKey}`;
        return md5(signString);
    }
}
/**
 * 网页扫码登录
 */
export class WebQrcodeLogin extends BaseRequest {
    timmer = null;
    extraCookie;
    interval = 2000;
    emitter = new TypedEmitter();
    on;
    once;
    off;
    /** @param params.extraCookie 是否通过 getBuvid 获取额外的 buvid3、buvid4 Cookie，默认 true */
    constructor(params = {}) {
        super(undefined, {
            headers: {
                "Content-Type": "application/x-www-form-urlencoded",
                cookie: null,
            },
        });
        this.extraCookie = params.extraCookie ?? true;
        this.on = this.emitter.on.bind(this.emitter);
        this.once = this.emitter.once.bind(this.emitter);
        this.off = this.emitter.off.bind(this.emitter);
    }
    /**
     * 获取登录二维码
     */
    async getQrcode() {
        return this.request.get("https://passport.bilibili.com/x/passport-login/web/qrcode/generate");
    }
    /**
     * 轮询二维码状态
     * 同时返回响应头中的 cookies 和 SESSDATA 过期时间 expires（Unix 秒级时间戳字符串）
     * @param qrcode_key
     */
    async poll(qrcode_key) {
        const res = await this.request.get("https://passport.bilibili.com/x/passport-login/web/qrcode/poll", {
            params: {
                qrcode_key: qrcode_key,
            },
            extra: {
                rawResponse: true,
            },
        });
        return { ...res.data, ...parseSetCookie(res.headers["set-cookie"]) };
    }
    async login() {
        let extraCookies = {};
        if (this.extraCookie) {
            const { buvid3, buvid } = await this.getBuvid();
            extraCookies = { buvid3, buvid4: buvid };
        }
        const data = await this.getQrcode();
        const qrcode_key = data.qrcode_key;
        this.emitter.emit("start" /* Event.start */);
        let count = 0;
        const timer = setInterval(async () => {
            const { cookies, expires, ...res } = await this.poll(qrcode_key);
            const response = res.data;
            if (response.code === 0) {
                const data = {
                    ...extraCookies,
                    ...cookies,
                    expires,
                    refresh_token: response.refresh_token,
                };
                this.emitter.emit("completed" /* Event.completed */, data);
                this.emitter.emit("end" /* Event.end */, res);
                clearInterval(timer);
                this.removeAllListeners();
            }
            else if (response.code === 86038) {
                this.emitter.emit("end" /* Event.end */, res);
                this.emitter.emit("error" /* Event.error */, res);
                clearInterval(timer);
                this.removeAllListeners();
            }
            else if (response.code === 86101 || response.code === 86090) {
                this.emitter.emit("scan" /* Event.scan */, res);
            }
            else {
                this.emitter.emit("end" /* Event.end */, res);
                this.emitter.emit("error" /* Event.error */, res);
                clearInterval(timer);
                this.removeAllListeners();
            }
            count++;
            if (count > 180) {
                this.emitter.emit("end" /* Event.end */, {
                    code: 86038,
                    message: "二维码已失效",
                    ttl: 1,
                    data: null,
                });
                this.emitter.emit("error" /* Event.error */, {
                    code: 86038,
                    message: "二维码已失效",
                    ttl: 1,
                    data: null,
                });
                clearInterval(timer);
                this.emitter.emit("end" /* Event.end */, res);
            }
        }, this.interval);
        this.timmer = timer;
        return data.url;
    }
    /**
     * 中断任务，并清除所有监听器
     */
    interrupt() {
        clearInterval(this.timmer);
        this.removeAllListeners();
    }
    /**
     * 移除所有监听事件
     */
    removeAllListeners(event) {
        if (event) {
            this.emitter.removeAllListeners(event);
        }
        else {
            this.emitter.removeAllListeners();
        }
    }
    /**
     * 检查 Cookie 是否需要刷新
     * @param credential 登录或上一次刷新返回的凭证
     * @returns 是否需要刷新，Cookie 已失效时抛出异常
     */
    async checkRefresh(credential) {
        const info = await this.getCookieInfo(credential);
        return !!info?.refresh;
    }
    async getCookieInfo(credential) {
        const res = await this.request.get("https://passport.bilibili.com/x/passport-login/web/cookie/info", {
            headers: { cookie: this.buildCookie(credential) },
            extra: { rawResponse: true },
        });
        if (res.data.code === -101) {
            throw new Error(`Cookie 已失效：${res.data.message}`);
        }
        if (res.data.code !== 0) {
            throw new Error(`检查 Cookie 是否需要刷新失败：${res.data.message}`);
        }
        return res.data.data;
    }
    /**
     * 刷新 Cookie，刷新后旧的 refresh_token 会失效
     * @param credential 登录或上一次刷新返回的凭证
     * @returns 刷新后的凭证，其中 refresh_token 用于下一次刷新
     */
    async refresh(credential) {
        const refreshCsrf = await this.getRefreshCsrf(credential);
        const res = await this.request.post("https://passport.bilibili.com/x/passport-login/web/cookie/refresh", {
            csrf: credential.bili_jct,
            refresh_csrf: refreshCsrf,
            refresh_token: credential.refresh_token,
            source: "main_web",
        }, {
            headers: { cookie: this.buildCookie(credential, crypto.randomUUID()) },
            extra: { rawResponse: true },
        });
        if (res.status !== 200 || res.data?.code !== 0) {
            throw new Error(`刷新 Cookie 失败：${res.data?.message ?? res.status}`);
        }
        const { cookies, expires } = parseSetCookie(res.headers["set-cookie"]);
        if (!cookies.SESSDATA || !cookies.bili_jct) {
            throw new Error("刷新 Cookie 失败：响应中缺少 SESSDATA 或 bili_jct");
        }
        const newCredential = {
            SESSDATA: cookies.SESSDATA,
            bili_jct: cookies.bili_jct,
            DedeUserID: cookies.DedeUserID,
            refresh_token: res.data.data.refresh_token,
            buvid3: credential.buvid3,
            buvid4: credential.buvid4,
        };
        await this.confirmRefresh(credential, newCredential);
        const result = {
            ...cookies,
            expires,
            refresh_token: newCredential.refresh_token,
        };
        if (this.extraCookie) {
            const { buvid3, buvid } = await this.getBuvid();
            result.buvid3 = buvid3;
            result.buvid4 = buvid;
        }
        return result;
    }
    buildCookie(credential, buvid3) {
        const cookies = {
            SESSDATA: credential.SESSDATA,
            bili_jct: credential.bili_jct,
            ac_time_value: credential.refresh_token,
        };
        if (credential.DedeUserID)
            cookies.DedeUserID = credential.DedeUserID;
        const b3 = buvid3 ?? credential.buvid3;
        if (b3)
            cookies.buvid3 = b3;
        if (credential.buvid4)
            cookies.buvid4 = credential.buvid4;
        return Object.entries(cookies)
            .map(([key, value]) => `${key}=${value}`)
            .join("; ");
    }
    getCorrespondPath(timestamp) {
        const encrypted = crypto.publicEncrypt({
            key: CORRESPOND_PUBLIC_KEY,
            padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
            oaepHash: "sha256",
        }, Buffer.from(`refresh_${timestamp}`));
        return encrypted.toString("hex");
    }
    async getRefreshCsrf(credential) {
        // 本机时钟偏快几秒就可能导致 correspond 返回 404。
        const info = await this.getCookieInfo(credential);
        const timestamp = info?.timestamp;
        if (!Number.isSafeInteger(timestamp) || timestamp <= 0) {
            throw new Error("刷新 Cookie 失败：服务器时间戳无效");
        }
        const res = await this.request.get(`https://www.bilibili.com/correspond/1/${this.getCorrespondPath(timestamp)}`, {
            headers: { cookie: this.buildCookie(credential, crypto.randomUUID()) },
            validateStatus: status => status === 200 || status === 404,
            extra: { rawResponse: true },
        });
        if (res.status === 404) {
            throw new Error("correspondPath 过期或错误");
        }
        const refreshCsrf = /<div id="1-name">(.+?)<\/div>/.exec(res.data)?.[1];
        if (!refreshCsrf) {
            throw new Error("获取刷新 Cookie 的 csrf 失败");
        }
        return refreshCsrf;
    }
    async confirmRefresh(oldCredential, newCredential) {
        await this.request.post("https://passport.bilibili.com/x/passport-login/web/confirm/refresh", {
            refresh_csrf: "refresh_csrf",
            source: "main_web",
            csrf: newCredential.bili_jct,
            refresh_token: oldCredential.refresh_token,
        }, {
            headers: { cookie: this.buildCookie(newCredential) },
            extra: { rawResponse: true },
        });
    }
}
