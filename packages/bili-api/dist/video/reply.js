import { BaseRequest } from "../base/index.js";
import Auth from "../base/Auth.js";
export default class Reply extends BaseRequest {
    oid;
    type;
    noAuthUseCookie;
    constructor(auth = new Auth(), noAuthUseCookie = true, oid, type) {
        super(auth);
        this.oid = oid;
        this.type = type;
        this.noAuthUseCookie = noAuthUseCookie;
    }
    /**
     * 设置评论区oid
     * @param oid 评论区oid
     */
    setOid(oid) {
        this.oid = oid;
    }
    /**
     * 设置评论区type
     * @param type @link https://socialsisteryi.github.io/bilibili-API-collect/docs/comment/#%E8%AF%84%E8%AE%BA%E5%8C%BA%E7%B1%BB%E5%9E%8B%E4%BB%A3%E7%A0%81
     */
    setType(type) {
        this.type = type;
    }
    /**
     * 列表
     * @param oid 目标评论区id,如果是稿件则为aid
     * @param type @link https://socialsisteryi.github.io/bilibili-API-collect/docs/comment/#%E8%AF%84%E8%AE%BA%E5%8C%BA%E7%B1%BB%E5%9E%8B%E4%BB%A3%E7%A0%81
     * @param sort 0: 按时间, 1: 按点赞, 2: 按回复
     * @param nohot 是否显示热评 0: 不显示, 1: 显示
     * @param pn 页码，默认1
     * @param ps 每页数量，默认20
     * @returns 参数太多，不想写了 @link https://socialsisteryi.github.io/bilibili-API-collect/docs/comment/#%E8%AF%84%E8%AE%BA%E6%9D%A1%E7%9B%AE%E5%AF%B9%E8%B1%A1
     */
    async list(params) {
        const url = `https://api.bilibili.com/x/v2/reply`;
        const data = {
            oid: this.oid,
            type: this.type,
            ...params,
            csrf: this?.auth?.cookieObj?.bili_jct,
        };
        return this.request.get(url, {
            params: data,
        });
    }
    /** 新版一级评论列表，按 cursor.next 翻页 */
    async listV2(params = {}) {
        return this.request.get("https://api.bilibili.com/x/v2/reply/main", {
            params: {
                oid: this.oid,
                type: this.type,
                mode: 3,
                next: 0,
                ps: 20,
                ...params,
            },
            extra: { useCookie: this.noAuthUseCookie },
        });
    }
    /** 楼中楼评论列表，按页码翻页 */
    async subList(params) {
        return this.request.get("https://api.bilibili.com/x/v2/reply/reply", {
            params: { oid: this.oid, type: this.type, pn: 1, ps: 20, ...params },
            extra: { useCookie: this.noAuthUseCookie },
        });
    }
    /**
     * 评论个数
     * @param oid 目标评论区id,如果是稿件则为aid
     * @param type @link https://socialsisteryi.github.io/bilibili-API-collect/docs/comment/#%E8%AF%84%E8%AE%BA%E5%8C%BA%E7%B1%BB%E5%9E%8B%E4%BB%A3%E7%A0%81
     */
    async count(params = {}) {
        const url = `https://api.bilibili.com/x/v2/reply/count`;
        const data = {
            oid: this.oid,
            type: this.type,
            ...params,
        };
        return this.request.get(url, {
            params: data,
        });
    }
    /**
     * 添加评论
     * @param oid 目标评论区id,如果是稿件则为aid
     * @param type @link https://socialsisteryi.github.io/bilibili-API-collect/docs/comment/#%E8%AF%84%E8%AE%BA%E5%8C%BA%E7%B1%BB%E5%9E%8B%E4%BB%A3%E7%A0%81
     * @param root 评论根节点id
     * @param parent 评论父节点id
     * @param message 评论内容
     * @param plat 评论平台, 1: web, 2: 安卓, 3: ios, 4: wp
     * @param at_name_to_mid 用户信息
     * @param pictures 图片地址
     */
    async add(params) {
        await this.auth.authLogin();
        const url = `https://api.bilibili.com/x/v2/reply/add`;
        const { gain_source, gaia_source, ...fields } = params;
        const data = {
            oid: this.oid,
            type: this.type,
            gaia_source: gaia_source ?? gain_source ?? "main_web",
            csrf: this.auth.cookieObj.bili_jct,
            statistics: JSON.stringify({ appId: 100, platform: 5 }),
            ...fields,
        };
        const signParams = await this.WbiSign({
            ...this.dm,
        });
        return this.request.post(`${url}?${signParams}`, data, {
            headers: {
                "content-type": "application/x-www-form-urlencoded",
            },
        });
    }
    /**
     * 评论点赞
     * @param oid 目标评论区id,如果是稿件则为aid
     * @param type @link https://socialsisteryi.github.io/bilibili-API-collect/docs/comment/#%E8%AF%84%E8%AE%BA%E5%8C%BA%E7%B1%BB%E5%9E%8B%E4%BB%A3%E7%A0%81
     * @param rpid 评论id
     * @param action 1: 点赞, 0: 取消点赞
     */
    async like(params) {
        this.auth.authLogin();
        const url = `https://api.bilibili.com/x/v2/reply/action`;
        const data = {
            type: this.type,
            oid: this.oid,
            ...params,
            csrf: this.auth.cookieObj.bili_jct,
        };
        return this.request.post(url, data, {
            headers: {
                "content-type": "application/x-www-form-urlencoded",
            },
            params: {
                csrf: this.auth.cookieObj.bili_jct,
            },
        });
    }
    /**
     * 评论点踩
     * @param oid 目标评论区id,如果是稿件则为aid
     * @param type @link https://socialsisteryi.github.io/bilibili-API-collect/docs/comment/#%E8%AF%84%E8%AE%BA%E5%8C%BA%E7%B1%BB%E5%9E%8B%E4%BB%A3%E7%A0%81
     * @param rpid 评论id
     * @param action 1: 点踩, 0: 取消点踩
     */
    async hate(params) {
        this.auth.authLogin();
        const url = `https://api.bilibili.com/x/v2/reply/hate`;
        const data = {
            type: this.type,
            oid: this.oid,
            ...params,
            csrf: this.auth.cookieObj.bili_jct,
        };
        return this.request.post(url, data, {
            headers: {
                "content-type": "application/x-www-form-urlencoded",
            },
            params: {
                csrf: this.auth.cookieObj.bili_jct,
            },
        });
    }
    /**
     * 评论删除
     * @param oid 目标评论区id,如果是稿件则为aid
     * @param type @link https://socialsisteryi.github.io/bilibili-API-collect/docs/comment/#%E8%AF%84%E8%AE%BA%E5%8C%BA%E7%B1%BB%E5%9E%8B%E4%BB%A3%E7%A0%81
     * @param rpid 评论id
     */
    async delete(params) {
        this.auth.authLogin();
        const url = `https://api.bilibili.com/x/v2/reply/del`;
        const data = {
            type: this.type,
            oid: this.oid,
            ...params,
            csrf: this.auth.cookieObj.bili_jct,
        };
        return this.request.post(url, data, {
            headers: {
                "content-type": "application/x-www-form-urlencoded",
            },
            params: {
                csrf: this.auth.cookieObj.bili_jct,
            },
        });
    }
    /**
     * 置顶评论
     * @param oid 目标评论区id,如果是稿件则为aid
     * @param type @link https://socialsisteryi.github.io/bilibili-API-collect/docs/comment/#%E8%AF%84%E8%AE%BA%E5%8C%BA%E7%B1%BB%E5%9E%8B%E4%BB%A3%E7%A0%81
     * @param rpid 评论id
     * @param action 1: 置顶, 0: 取消置顶
     */
    async top(params) {
        this.auth.authLogin();
        const url = `https://api.bilibili.com/x/v2/reply/top`;
        const data = {
            type: this.type,
            oid: this.oid,
            ...params,
            csrf: this.auth.cookieObj.bili_jct,
        };
        return this.request.post(url, data, {
            headers: {
                "content-type": "application/x-www-form-urlencoded",
            },
            params: {
                csrf: this.auth.cookieObj.bili_jct,
            },
        });
    }
    /**
     * 举报评论
     * @param oid 目标评论区id,如果是稿件则为aid
     * @param type @link https://socialsisteryi.github.io/bilibili-API-collect/docs/comment/#%E8%AF%84%E8%AE%BA%E5%8C%BA%E7%B1%BB%E5%9E%8B%E4%BB%A3%E7%A0%81
     * @param rpid 评论id
     * @param reason 举报理由 0: 其他 1: 垃圾广告 2: 色情 3: 刷屏 4: 引战 5: 剧透 6: 政治 7: 人身攻击 8: 内容不相关 9: 违法违规 10：低俗 11: 非法网站 12: 赌博诈骗 13: 传播不实信息 14:怂恿教唆信息 15:侵犯隐私 16:抢楼 17:青少年不良信息
     * @param content 举报内容 	reason=0时有效
     */
    async report(params) {
        this.auth.authLogin();
        const url = `https://api.bilibili.com/x/v2/reply/report`;
        const data = {
            type: this.type,
            oid: this.oid,
            ...params,
        };
        return this.request.post(url, data, {
            headers: {
                "content-type": "application/x-www-form-urlencoded",
            },
            params: {
                csrf: this.auth.cookieObj.bili_jct,
            },
        });
    }
}
