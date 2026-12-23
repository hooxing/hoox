/** 用户端与服务端共用的上传上限；浏览器按子路径引入，避免带上整个协议 Schema。 */

/** API 与数据库共同遵守的 UTF-8 字节上限；字符数不能替代此边界。 */
export const MAX_RESOURCE_UPLOAD_BYTES = 16 * 1_024 * 1_024;

/** 单条消息可携带的附件数。 */
export const MAX_ATTACHMENTS_PER_INPUT = 20;
