import { TvQrcodeLogin, WebQrcodeLogin } from "./user/login.js";
import Auth from "./base/Auth.js";
import { BiliResponseError } from "./base/Error.js";
import Live from "./live/index.js";
import Platform from "./platform/index.js";
export * from "./platform/upload.js";
import Search from "./search/index.js";
import User from "./user/index.js";
import Video from "./video/index.js";
import Reply from "./video/reply.js";
import Common from "./common/index.js";
import { WbiSign } from "./base/sign.js";
import { fakeBuvid3, fakeDmCoverImgStr, subtitleJsonToSrt, parseSetCookie } from "./utils/index.js";
import Downloader from "./utils/downloader.js";
import { BcutASR } from "./bCut/asr.js";
export * from "./bCut/asr.js";
declare module "axios" {
    interface AxiosRequestConfig {
        extra?: {
            wbiSign?: boolean;
            rawResponse?: boolean;
            useCookie?: boolean;
        };
    }
}
declare class Client {
    auth: Auth;
    useCookie: boolean;
    /**
     * @param noAuthUseCookie 无需登录的接口是否使用cookie
     */
    constructor(auth?: Auth, noAuthUseCookie?: boolean);
    get live(): Live;
    get user(): User;
    get platform(): Platform;
    get search(): Search;
    get common(): Common;
    get video(): Video;
    get reply(): Reply;
    /**
     * 创建一个新的视频对象
     * @param aid 视频aid
     */
    newVideo(aid: number): Promise<Video>;
    /**
     * 创建一个新的评论区对象
     * @param oid 评论区oid
     * @param type @link https://socialsisteryi.github.io/bilibili-API-collect/docs/comment/#%E8%AF%84%E8%AE%BA%E5%8C%BA%E7%B1%BB%E5%9E%8B%E4%BB%A3%E7%A0%81
     */
    newReply(oid: number, type: number): Promise<Reply>;
    /**
     * 加载cookie文件，仅限TvQrcodeLogin返回的参数
     * @param path cookie文件路径
     */
    loadCookieFile(path: string): Promise<void>;
    /**
     * 设置登录相关参数
     */
    setAuth(cookie: {
        bili_jct: string;
        SESSDATA: string;
        DedeUserID: string | number;
        [key: string]: string | number;
    }, uid: number, accessToken?: string): Promise<void>;
}
declare const utils: {
    WbiSign: typeof WbiSign;
    fakeBuvid3: typeof fakeBuvid3;
    fakeDmCoverImgStr: typeof fakeDmCoverImgStr;
    protobufDecode: (buffer: Buffer) => Promise<import("@bufbuild/protobuf").JsonValue>;
    protoBufToXml: (buffer: Buffer) => Promise<string>;
    subtitleJsonToSrt: typeof subtitleJsonToSrt;
    parseSetCookie: typeof parseSetCookie;
};
export { TvQrcodeLogin, Client, utils, WebQrcodeLogin, Common, Reply, Video, User, Search, Platform, Live, Auth, BiliResponseError, Downloader, BcutASR, };
export type { WebCredential, WebRefreshResponse, } from "./user/login.js";
