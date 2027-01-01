import { BaseRequest } from "../base/index.js";
import { TypedEmitter } from "tiny-typed-emitter";
import type { CommonResponse } from "../types/index.js";
interface TvLoginResponse {
    /** 0：成功;86039: 二维码尚未扫描;86038：二维码已失效;86090：二维码已扫码未确认 */
    code: 0 | 86039 | 86038 | 86090;
    message: string;
    ttl: 1;
    data: any | null;
}
interface TvEmitterEvents {
    start: () => void;
    scan: (response: TvLoginResponse) => void;
    completed: (response: TvLoginResponse) => void;
    error: (response: TvLoginResponse) => void;
    end: (response: TvLoginResponse) => void;
}
type WebLoginResponse = CommonResponse<{
    url: string;
    refresh_token: string;
    timestamp: number;
    /** 0：成功;86101:二维码尚未扫描;86038：二维码已失效;86090：二维码已扫码未确认 */
    code: 0 | 86101 | 86038 | 86090;
    message: string;
}>;
interface WebCompleteResponse {
    DedeUserID: string;
    DedeUserID__ckMd5: string;
    /** SESSDATA 的过期时间，Unix 秒级时间戳；未提供有效过期属性时省略 */
    expires?: string;
    SESSDATA: string;
    bili_jct: string;
    refresh_token: string;
    buvid3?: string;
    buvid4?: string;
}
/** 刷新 Cookie 所需的凭证，`completed` 事件的返回值可直接传入 */
export interface WebCredential {
    SESSDATA: string;
    bili_jct: string;
    /** 登录或上一次刷新返回的 refresh_token，即 Cookie 中的 ac_time_value */
    refresh_token: string;
    DedeUserID?: string;
    buvid3?: string;
    buvid4?: string;
}
/** 刷新后的凭证，结构与 `completed` 事件一致，可直接用于下一次刷新 */
export interface WebRefreshResponse extends Partial<WebCompleteResponse> {
    refresh_token: string;
}
interface WebEmitterEvents {
    start: () => void;
    scan: (response: WebLoginResponse) => void;
    completed: (response: WebCompleteResponse) => void;
    error: (response: WebLoginResponse) => void;
    end: (response: WebLoginResponse) => void;
}
/**
 * TV扫码登录
 */
export declare class TvQrcodeLogin extends BaseRequest {
    private appkey;
    private secretKey;
    private timmer;
    emitter: TypedEmitter<TvEmitterEvents>;
    on: TypedEmitter<TvEmitterEvents>["on"];
    once: TypedEmitter<TvEmitterEvents>["once"];
    off: TypedEmitter<TvEmitterEvents>["off"];
    interval: number;
    constructor();
    /**
     * 获取登录二维码
     */
    getQrcode(): Promise<{
        url: string;
        auth_code: string;
    }>;
    /**
     * 轮询二维码状态
     * @param auth_code
     */
    poll(auth_code: string): Promise<TvLoginResponse>;
    login(): Promise<string>;
    refresh(access_key: string, refresh_token: string): Promise<CommonResponse<TvLoginResponse>>;
    /**
     * 中断任务，并清除所有监听器
     */
    interrupt(): void;
    /**
     * 移除所有监听事件
     */
    removeAllListeners(event?: keyof TvEmitterEvents): void;
    /**
     * 生成签名
     * @param params 签名参数
     */
    generateSign(params: any): string;
}
/**
 * 网页扫码登录
 */
export declare class WebQrcodeLogin extends BaseRequest {
    private timmer;
    private extraCookie;
    interval: number;
    emitter: TypedEmitter<WebEmitterEvents>;
    on: TypedEmitter<WebEmitterEvents>["on"];
    once: TypedEmitter<WebEmitterEvents>["once"];
    off: TypedEmitter<WebEmitterEvents>["off"];
    /** @param params.extraCookie 是否通过 getBuvid 获取额外的 buvid3、buvid4 Cookie，默认 true */
    constructor(params?: {
        extraCookie?: boolean;
    });
    /**
     * 获取登录二维码
     */
    getQrcode(): Promise<{
        url: string;
        qrcode_key: string;
    }>;
    /**
     * 轮询二维码状态
     * 同时返回响应头中的 cookies 和 SESSDATA 过期时间 expires（Unix 秒级时间戳字符串）
     * @param qrcode_key
     */
    poll(qrcode_key: string): Promise<WebLoginResponse & {
        cookies: Record<string, string>;
        expires?: string;
    }>;
    login(): Promise<string>;
    /**
     * 中断任务，并清除所有监听器
     */
    interrupt(): void;
    /**
     * 移除所有监听事件
     */
    removeAllListeners(event?: keyof WebEmitterEvents): void;
    /**
     * 检查 Cookie 是否需要刷新
     * @param credential 登录或上一次刷新返回的凭证
     * @returns 是否需要刷新，Cookie 已失效时抛出异常
     */
    checkRefresh(credential: WebCredential): Promise<boolean>;
    private getCookieInfo;
    /**
     * 刷新 Cookie，刷新后旧的 refresh_token 会失效
     * @param credential 登录或上一次刷新返回的凭证
     * @returns 刷新后的凭证，其中 refresh_token 用于下一次刷新
     */
    refresh(credential: WebCredential): Promise<WebRefreshResponse>;
    private buildCookie;
    private getCorrespondPath;
    private getRefreshCsrf;
    private confirmRefresh;
}
export {};
