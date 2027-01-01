import { BaseRequest } from "../base/index.js";
import Auth from "../base/Auth.js";
import type { GetBiliTicketReturnType } from "../types/common.js";
export default class Common extends BaseRequest {
    noAuthUseCookie: boolean;
    constructor(auth?: Auth, noAuthUseCookie?: boolean);
    /**
     * 获取 bili_ticket，无需登录
     * @param useCookie 是否使用 Cookie，启用时从 bili_jct 读取 csrf
     * @link https://github.com/pskdje/bilibili-API-collect/blob/main/docs/misc/sign/bili_ticket.md
     */
    getBiliTicket(useCookie?: boolean): Promise<GetBiliTicketReturnType>;
    /**
     * 获取分区
     */
    getAreas(params?: {
        appKey?: string;
        versionId?: string;
        nscode?: number;
    }): Promise<{
        versionId: any;
        appVersionId: any;
        areaData: any[];
    }>;
}
