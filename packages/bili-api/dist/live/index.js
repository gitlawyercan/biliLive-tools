import { BaseRequest } from "../base/index.js";
import Auth from "../base/Auth.js";
export default class Live extends BaseRequest {
    noAuthUseCookie;
    constructor(auth = new Auth(), noAuthUseCookie = true) {
        super(auth);
        this.noAuthUseCookie = noAuthUseCookie;
    }
    /**
     * 获取房间信息
     * @param room_id 房间号
     * @returns
     */
    getRoomInfo(room_id, useCookie = this.noAuthUseCookie) {
        return this.request.get(`https://api.live.bilibili.com/room/v1/Room/get_info`, {
            params: {
                room_id: room_id,
            },
            extra: {
                useCookie,
            },
        });
    }
    /**
     * 获取网页端直播间信息
     * @param room_id 房间号
     * @param useCookie 是否使用 Cookie
     */
    async getInfoByRoom(room_id) {
        const signParams = await this.WbiSign({
            room_id,
            web_location: "444.8",
        });
        return this.request.get(`https://api.live.bilibili.com/xlive/web-room/v1/index/getInfoByRoom?${signParams}`);
    }
    /**
     *
     * @param {number} params.user_id 用户id
     * @param {number} params.room_id 直播房间号
     * @param {number} [params.page] 页码
     * @param {number} [params.page_size] 数据大小
     * @param {boolean} [useCookie] 是否使用cookie
     * @returns
     */
    getGuardTopList(params, useCookie = this.noAuthUseCookie) {
        return this.request.get(`https://api.live.bilibili.com/xlive/app-room/v2/guardTab/topList`, {
            params: params,
            extra: {
                useCookie,
            },
        });
    }
    /**
     *
     * @param {number} uid 用户id
     * @param {boolean} [useCookie] 是否使用cookie
     *
     */
    getMasterInfo(uid, useCookie = this.noAuthUseCookie) {
        return this.request.get("https://api.live.bilibili.com/live_user/v1/Master/info", {
            params: {
                uid: uid,
            },
            extra: {
                useCookie,
            },
        });
    }
    /**
     * 获取直播回放列表
     * @param params
     * @param params.live_uid 主播uid
     * @param params.time_range 时间范围 1: 最近3天 2: 最近7天 3: 最近14天
     * @param params.page 页码
     * @param params.page_size 每页大小
     * @returns
     */
    getSliceList(params) {
        return this.request.get("https://api.live.bilibili.com/xlive/web-room/v1/videoService/GetOtherSliceList", {
            params: params,
        });
    }
    /**
     * 获取直播回放流
     * @param params
     * @param params.live_key 直播key
     * @param params.start_time 开始时间
     * @param params.end_time 结束时间
     * @param params.live_uid 房间id
     * @param params.web_location 未知字段，未知含义
     * @returns
     */
    getSliceStream(params) {
        return this.request.get("https://api.live.bilibili.com/xlive/web-room/v1/videoService/GetUserSliceStream", {
            params: params,
        });
    }
}
