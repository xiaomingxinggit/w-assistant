/**
 * 本地数据持久化与导出模块 (Storage & Export Store)
 * 职责：
 * 1. 管理千川归档与旧版直播缓存文件
 * 2. 导出 CSV 汇总报告与事件明细 (遵循无 middle dot 规范)
 */

const fs = require('fs');
const path = require('path');
const { QianchuanSnapshots } = require('./qianchuan');
const { LivePerformanceSnapshots } = require('./live-performance');

class LocalStore {
    constructor(dataDir) {
        this.dataDir = dataDir || path.resolve(__dirname, '../../data');
        if (!fs.existsSync(this.dataDir)) {
            fs.mkdirSync(this.dataDir, { recursive: true });
        }
        this.eventsLogFile = path.join(this.dataDir, 'stream_events.jsonl');
        this.snapshotsFile = path.join(this.dataDir, 'room_snapshots.json');
        this.qianchuan = new QianchuanSnapshots(this.dataDir);
        this.livePerformance = new LivePerformanceSnapshots(this.dataDir);
    }

    clearLiveCache() {
        fs.rmSync(this.snapshotsFile, { force: true });
        fs.rmSync(this.eventsLogFile, { force: true });
    }

    /**
     * 导出多房间汇总报表为标准 CSV 格式
     */
    exportRoomsToCsv(rooms) {
        const headers = [
            '房间ID',
            '店铺名称',
            '直播状态',
            '是否在线',
            'GMV金额(元)',
            '在线人数',
            '成交人数',
            '成交件数',
            '投放消耗(元)',
            'GPM(元)',
            '人均观看时长(秒)',
            '当前讲解商品',
            '商品讲解销售额(元)',
            '商品剩余库存'
        ];

        const rows = rooms.map(room => {
            const m = room.latestMetrics || {};
            const p = room.explainingProduct || {};
            return [
                `"${room.roomId}"`,
                `"${(room.shopName || '').replace(/"/g, '""')}"`,
                `"${room.liveStatusText || ''}"`,
                room.isOnline ? '在线' : '离线',
                m.gmv_amount_yuan || 0,
                m.online_viewers_count || 0,
                m.pay_users_count || 0,
                m.pay_combo_orders_count || 0,
                m.ad_cost_yuan || 0,
                m.gpm_amount_yuan || 0,
                m.avg_watch_duration_seconds || 0,
                `"${(p.productName || '').replace(/"/g, '""')}"`,
                p.product_pay_amount_yuan || 0,
                p.product_stock_count || 0
            ].join(',');
        });

        // 统一使用 UTF-8 BOM 以兼容 Excel 中文显示
        const bom = '\uFEFF';
        return bom + [headers.join(','), ...rows].join('\r\n');
    }
}

module.exports = {
    LocalStore
};
