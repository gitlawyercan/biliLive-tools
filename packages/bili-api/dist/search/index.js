import { fakeBuvid3 } from "../utils/index.js";
import { BaseRequest } from "../base/index.js";
import Auth from "../base/Auth.js";
export default class Search extends BaseRequest {
    noAuthUseCookie;
    constructor(auth = new Auth(), useCookie = true) {
        super(auth);
        this.noAuthUseCookie = useCookie;
    }
    async all(params, useCookie = this.noAuthUseCookie) {
        let cookie = this.auth.cookie;
        if (!this.auth.cookie) {
            cookie = `buvid3=${fakeBuvid3()}`;
        }
        else {
            if (!useCookie) {
                cookie = `buvid3=${fakeBuvid3()}`;
            }
        }
        const signParams = await this.WbiSign(params);
        const res = this.request.get(`https://api.bilibili.com/x/web-interface/wbi/search/all/v2?${signParams}`, {
            headers: {
                cookie: cookie,
                Referer: "https://search.bilibili.com",
            },
        });
        return res;
    }
    /**
     * 分类搜索
     * @param {SearchTypeParams} params - 搜索参数
     */
    async type(params, useCookie = this.noAuthUseCookie) {
        let cookie = this.auth.cookie;
        if (!this.auth.cookie) {
            cookie = `buvid3=${fakeBuvid3()}`;
        }
        else {
            if (!useCookie) {
                cookie = `buvid3=${fakeBuvid3()}`;
            }
        }
        const signParams = await this.WbiSign(params);
        const res = this.request.get(`https://api.bilibili.com/x/web-interface/wbi/search/type?${signParams}`, {
            headers: {
                cookie: cookie,
                Referer: "https://search.bilibili.com",
            },
        });
        return res;
    }
}
