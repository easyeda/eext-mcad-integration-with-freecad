import * as extensionConfig from '../extension.json';
import freecadScriptContent from '../script/Interactive-with-easyeda.py';

const FREECAD_WEBSOCKET_ID = 'freecad-pcb-exporter';
const DEFAULT_FREECAD_ADDRESS = 'ws://localhost:8766';
const BIDIRECTIONAL_LISTENER_ID = 'freecad-bidirectional-sync';
const BIDIRECTIONAL_MOUSE_ID = 'freecad-bidirectional-mouse';
const MIL_TO_MM = 0.0254;
const MM_TO_MIL = 1 / 0.0254;

let isExporting = false;
let isExportingShell = false;
let shellExportStartTime = 0; // 记录外壳导出开始时间，用于超时检测
let activeUploadSessionId: string | null = null;
let shellRefreshTimer: ReturnType<typeof setTimeout> | null = null;
let pendingShellRefresh = false;
let shellPollTimer: ReturnType<typeof setInterval> | null = null;
let lastShellFileSize = 0;
let lastShellFileContentPrefix = ''; // 记录外壳文件前1KB的base64，用于内容变化检测
let lastShellExportSilent = false; // 标记上次外壳导出是否为静默模式（用于import_complete时决定是否弹提示）

const CHUNK_SIZE = 512 * 1024; // 512KB per chunk
const STORAGE_KEY_PCB_SYNC = 'freecad_pcb_sync';
const STORAGE_KEY_SHELL_SYNC = 'freecad_shell_sync';

function isPcbSyncEnabled(): boolean {
	return eda.sys_Storage.getExtensionUserConfig(STORAGE_KEY_PCB_SYNC) === true;
}

function isShellSyncEnabled(): boolean {
	return eda.sys_Storage.getExtensionUserConfig(STORAGE_KEY_SHELL_SYNC) === true;
}

function isAnySyncEnabled(): boolean {
	return isPcbSyncEnabled() || isShellSyncEnabled();
}
let wsReady = false;
const designatorToPrimitiveId: Map<string, string> = new Map();
const freecadLabelToDesignator: Map<string, string> = new Map();
const primitiveIdToDesignator: Map<string, string> = new Map();

function stateSnapshot(): string {
	return `wsReady=${wsReady}, isExporting=${isExporting}, isExportingShell=${isExportingShell}, pcbSync=${isPcbSyncEnabled()}, shellSync=${isShellSyncEnabled()}, edaMap=${designatorToPrimitiveId.size}, fcMap=${freecadLabelToDesignator.size}`;
}

export function activate(status?: 'onStartupFinished', arg?: string): void {
	// 启动时重置同步状态为false，确保每次重启都需要用户手动启用
	eda.sys_Storage.setExtensionUserConfig(STORAGE_KEY_PCB_SYNC, false);
	eda.sys_Storage.setExtensionUserConfig(STORAGE_KEY_SHELL_SYNC, false);
}

export function about(): void {
	eda.sys_Dialog.showInformationMessage(
		eda.sys_I18n.text('PCB FreeCAD 导出工具 v', undefined, undefined, extensionConfig.version),
		eda.sys_I18n.text('About'),
	);
}

// ==================== 连接 ====================

async function connectToFreeCADAsync(): Promise<void> {
	return new Promise((resolve, reject) => {
		try {
			const timeoutId = setTimeout(() => {
				if (!wsReady)
					reject(new Error('连接超时'));
			}, 5000);
			eda.sys_WebSocket.register(FREECAD_WEBSOCKET_ID, DEFAULT_FREECAD_ADDRESS, handleFreeCADMessage, () => {
				clearTimeout(timeoutId);
				wsReady = true;
				console.log(`[连接] 连接成功, ${stateSnapshot()}`);
				if (isAnySyncEnabled()) {
					console.log(`[连接] 恢复FreeCAD端监听`);
					sendToFreeCAD({ type: 'enable_monitor' });
				}
				resolve();
			});
		}
		catch (error) { reject(error); }
	});
}

export function connectFreeCAD(): void {
	if (wsReady) {
		eda.sys_Message.showToastMessage(eda.sys_I18n.text('已连接到FreeCAD服务器'), ESYS_ToastMessageType.INFO);
		return;
	}
	eda.sys_Message.showToastMessage(eda.sys_I18n.text('正在连接到FreeCAD服务器...'), ESYS_ToastMessageType.INFO);
	try {
		eda.sys_WebSocket.register(FREECAD_WEBSOCKET_ID, DEFAULT_FREECAD_ADDRESS, handleFreeCADMessage, () => {
			wsReady = true;
			console.log(`[连接] 连接成功, ${stateSnapshot()}`);
			if (isAnySyncEnabled()) {
				console.log(`[连接] 恢复FreeCAD端监听`);
				sendToFreeCAD({ type: 'enable_monitor' });
			}
			eda.sys_Message.showToastMessage(eda.sys_I18n.text('成功连接到FreeCAD服务器!'), ESYS_ToastMessageType.SUCCESS);
		});
	}
	catch (error) {
		eda.sys_Message.showToastMessage(eda.sys_I18n.text('连接FreeCAD失败: ${1}', undefined, undefined, (error as Error).message), ESYS_ToastMessageType.ERROR);
	}
}

// ==================== 消息处理 ====================

async function handleFreeCADMessage(event: MessageEvent<any>): Promise<void> {
	wsReady = true;
	try {
		const raw = typeof event === 'string' ? event : (event as any).data || event;
		const message = typeof raw === 'string' ? JSON.parse(raw) : raw;
		console.log(`[收到] type=${message.type}, ${stateSnapshot()}`);
		switch (message.type) {
			case 'pong':
				break;
			case 'connection_confirmed':
				eda.sys_Message.showToastMessage(eda.sys_I18n.text('FreeCAD连接已确认'), ESYS_ToastMessageType.SUCCESS);
				break;
			case 'upload_progress':
			if (!lastShellExportSilent)
				eda.sys_Message.showToastMessage(eda.sys_I18n.text('处理中 ${1}%', undefined, undefined, message.progress), ESYS_ToastMessageType.INFO);
			break;
			case 'upload_started':
				console.log(`[上传] 服务端已接受分片上传, sessionId=${message.sessionId}`);
				break;
			case 'chunk_received':
				if (activeUploadSessionId === message.sessionId) {
					const pct = Math.round(message.received / message.total * 100);
					console.log(`[上传] 分片 ${message.index} 已确认, 进度 ${pct}%`);
				}
				break;
			case 'upload_complete':
				if (!lastShellExportSilent)
					eda.sys_Message.showToastMessage(eda.sys_I18n.text('文件上传完成，正在导入到FreeCAD...'), ESYS_ToastMessageType.SUCCESS);
				break;
			case 'import_started':
				if (!(message.fileType === 'shell' && lastShellExportSilent))
					eda.sys_Message.showToastMessage(eda.sys_I18n.text('正在导入STEP文件到FreeCAD...'), ESYS_ToastMessageType.INFO);
				break;
			case 'import_progress':
				if (activeUploadSessionId === message.sessionId) {
					const sec = Math.round(message.elapsed_ms / 1000);
					console.log(`[导入] 进行中, 已耗时 ${sec}s`);
				}
				break;
			case 'import_complete':
		isExporting = false;
		isExportingShell = false;
		activeUploadSessionId = null;
		if (message.fileType === 'shell') {
			// 同步完成，重置节流时钟，确保用户立即修改不会被节流（消除4秒盲区）
			lastShellSyncAttemptTime = 0;
			// 静默模式下不弹提示
			if (!lastShellExportSilent)
				eda.sys_Message.showToastMessage(eda.sys_I18n.text('3D外壳导入完成: ${1}', undefined, undefined, message.details || eda.sys_I18n.text('成功')), ESYS_ToastMessageType.SUCCESS);
			else
				console.log('[外壳刷新] 导入完成（静默）');
			// 检查是否有待处理的外壳刷新（用户在导出期间又修改了外壳）
			if (pendingShellRefresh) {
				pendingShellRefresh = false;
				scheduleShellRefresh();
			}
		}
			else {
				eda.sys_Message.showToastMessage(eda.sys_I18n.text('PCB导入完成: ${1}', undefined, undefined, message.details || eda.sys_I18n.text('成功')), ESYS_ToastMessageType.SUCCESS);
			}
			break;
		case 'error':
			isExporting = false;
			isExportingShell = false;
			activeUploadSessionId = null;
			// 错误后重置节流时钟，允许用户立即重试（消除4秒盲区）
			lastShellSyncAttemptTime = 0;
			if (!lastShellExportSilent)
				eda.sys_Message.showToastMessage(eda.sys_I18n.text('FreeCAD错误: ${1}', undefined, undefined, message.message), ESYS_ToastMessageType.ERROR);
			else
				console.error('[外壳刷新] FreeCAD错误:', message.message);
			// 错误后也检查待刷新
			if (pendingShellRefresh) {
				pendingShellRefresh = false;
				scheduleShellRefresh();
			}
			break;
			case 'mapping_result':
				await handleMappingResult(message.mapping);
				break;
			case 'position_update_from_freecad':
				await handlePositionUpdateFromFreecad(message);
				break;
			case 'cross_probe_from_freecad':
				await handleCrossProbeFromFreecad(message);
				break;
			case 'delete_from_freecad':
				await handleDeleteFromFreecad(message);
				break;
			case 'document_changed':
				if (isAnySyncEnabled()) {
					disablePcbSync();
					disableShellSync();
					eda.sys_Message.showToastMessage(eda.sys_I18n.text('FreeCAD文档已切换，双向交互已自动停止，请重新启用'), ESYS_ToastMessageType.WARNING);
				}
				break;
			default:
				console.log(`[收到] 未知消息类型: ${message.type}`);
		}
	}
	catch (error) {
		console.error(`[收到] 消息处理异常:`, error);
	}
}

// ==================== 分片上传工具 ====================

function arrayBufferToBase64(buffer: ArrayBuffer): string {
	const bytes = new Uint8Array(buffer);
	const chunkSize = 8192;
	let binary = '';
	for (let i = 0; i < bytes.length; i += chunkSize) {
		const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
		binary += String.fromCharCode.apply(null, slice);
	}
	return btoa(binary);
}

async function sendFileChunked(buffer: ArrayBuffer, filename: string, isShell: boolean = false): Promise<void> {
	const sessionId = Date.now().toString(36) + Math.random().toString(36).substring(2);
	activeUploadSessionId = sessionId;

	const totalSize = buffer.byteLength;
	const totalChunks = Math.ceil(totalSize / CHUNK_SIZE);

	sendToFreeCAD({
		type: 'file_upload_start',
		sessionId,
		filename,
		totalSize,
		totalChunks,
		isShell,
	});

	// Wait a tick for server to be ready
	await new Promise(r => setTimeout(r, 50));

	for (let i = 0; i < totalChunks; i++) {
		if (!wsReady)
			throw new Error('上传过程中连接断开');
		const start = i * CHUNK_SIZE;
		const end = Math.min(start + CHUNK_SIZE, totalSize);
		const chunk = buffer.slice(start, end);
		const base64Data = arrayBufferToBase64(chunk);

		sendToFreeCAD({
			type: 'file_upload_chunk',
			sessionId,
			index: i,
			data: base64Data,
		});

		// Yield to event loop every 10 chunks to avoid blocking UI
		if (i % 10 === 9) {
			await new Promise(r => setTimeout(r, 0));
		}
	}

	console.log(`[上传] 所有分片已发送: ${totalChunks} 片, ${(totalSize / 1024).toFixed(1)} KB, isShell=${isShell}`);
}

// ==================== 导出 ====================

export async function exportToFreeCAD(): Promise<void> {
	if (isExporting || isExportingShell) {
		eda.sys_Message.showToastMessage(eda.sys_I18n.text('正在导出中，请稍候...'), ESYS_ToastMessageType.INFO);
		return;
	}
	try {
		isExporting = true;
		disablePcbSync();
		disableShellSync();
		if (!wsReady) {
			eda.sys_Message.showToastMessage(eda.sys_I18n.text('正在连接到FreeCAD服务器...'), ESYS_ToastMessageType.INFO);
			await connectToFreeCADAsync();
			if (!wsReady)
				throw new Error('无法连接到FreeCAD服务器');
		}
		eda.sys_Message.showToastMessage(eda.sys_I18n.text('正在获取PCB 3D STEP文件...'), ESYS_ToastMessageType.INFO);
		const pcbFile = await eda.pcb_ManufactureData.get3DFile('pcbModel', 'step', ['Component Model'], 'Parts');
		if (!pcbFile)
			throw new Error('无法获取PCB 3D STEP文件');
		eda.sys_Message.showToastMessage(eda.sys_I18n.text('PCB STEP文件获取成功: ${1} (${2} KB)', undefined, undefined, pcbFile.name, (pcbFile.size / 1024).toFixed(2)), ESYS_ToastMessageType.SUCCESS);

		const fileArrayBuffer = await new Promise<ArrayBuffer>((resolve, reject) => {
			const reader = new FileReader();
			reader.onload = () => {
				if (reader.result instanceof ArrayBuffer)
					resolve(reader.result); else reject(new Error('FileReader返回的不是ArrayBuffer'));
			};
			reader.onerror = () => reject(reader.error || new Error('文件读取失败'));
			reader.readAsArrayBuffer(pcbFile);
		});
		if (fileArrayBuffer.byteLength === 0)
			throw new Error('PCB文件数据为空');

		const filename = pcbFile.name.endsWith('.step') ? pcbFile.name : `${pcbFile.name}.step`;
		eda.sys_Message.showToastMessage(eda.sys_I18n.text('正在发送文件到FreeCAD: ${1} KB', undefined, undefined, (fileArrayBuffer.byteLength / 1024).toFixed(2)), ESYS_ToastMessageType.INFO);
		await sendFileChunked(fileArrayBuffer, filename, false);
	}
	catch (error) {
		isExporting = false;
		eda.sys_Message.showToastMessage(eda.sys_I18n.text('导出失败: ${1}', undefined, undefined, (error as Error).message), ESYS_ToastMessageType.ERROR);
	}
}

// ==================== 导出3D外壳 ====================

export async function exportShellToFreeCAD(silent: boolean = false): Promise<void> {
	if (isExporting || isExportingShell) {
		if (!silent)
			eda.sys_Message.showToastMessage(eda.sys_I18n.text('正在导出中，请稍候...'), ESYS_ToastMessageType.INFO);
		return;
	}
	try {
		isExportingShell = true;
		shellExportStartTime = Date.now();
		lastShellExportSilent = silent;
		if (!wsReady) {
			if (!silent)
				eda.sys_Message.showToastMessage(eda.sys_I18n.text('正在连接到FreeCAD服务器...'), ESYS_ToastMessageType.INFO);
			await connectToFreeCADAsync();
			if (!wsReady)
				throw new Error('无法连接到FreeCAD服务器');
		}
		if (!silent)
			eda.sys_Message.showToastMessage(eda.sys_I18n.text('正在获取3D外壳STEP文件...'), ESYS_ToastMessageType.INFO);
		const shellFile = await eda.pcb_ManufactureData.get3DShellFile('shell', 'step');
		if (!shellFile)
			throw new Error(eda.sys_I18n.text('无法获取3D外壳文件，请先在PCB中绘制3D外壳图元'));

		// 快速变化检测：只读1KB做指纹，避免每次都读取完整文件触发加载进度条
		// 注意：STEP文件头部含时间戳，所以从文件中间读取（跳过HEADER段）
		const fingerprintOffset = Math.min(2048, Math.floor(shellFile.size / 2));
		const prefixBuffer = await new Promise<ArrayBuffer>((resolve, reject) => {
			const reader = new FileReader();
			reader.onload = () => {
				if (reader.result instanceof ArrayBuffer)
					resolve(reader.result); else reject(new Error('FileReader返回的不是ArrayBuffer'));
			};
			reader.onerror = () => reject(reader.error || new Error('文件读取失败'));
			reader.readAsArrayBuffer(shellFile.slice(fingerprintOffset, fingerprintOffset + 1024));
		});
		const contentPrefix = arrayBufferToBase64(prefixBuffer);

		// 诊断日志：输出指纹信息（临时，用于验证指纹检测是否生效）
		const prefixPreview = contentPrefix.substring(0, 40);
		const fingerprintMatch = lastShellFileSize > 0 && shellFile.size === lastShellFileSize && contentPrefix === lastShellFileContentPrefix;
		console.log(`[外壳指纹] size=${shellFile.size}(last=${lastShellFileSize}), offset=${fingerprintOffset}, prefix=${prefixPreview}..., match=${fingerprintMatch}`);

		// 文件大小 + 1KB内容指纹，两者都相同则跳过（不读完整文件、不发送、无任何提示）
		if (fingerprintMatch) {
			isExportingShell = false;
			pendingShellRefresh = false; // 内容未变，清除待刷新标记
			return; // 静默跳过
		}

		// 内容有变化，读取完整文件
		console.log(`[外壳刷新] 检测到文件变化 (新大小=${shellFile.size}, 上次=${lastShellFileSize})，开始同步`);
		lastShellFileSize = shellFile.size;
		lastShellFileContentPrefix = contentPrefix;
		lastShellSyncAttemptTime = Date.now(); // 只在实际发送时更新节流时钟

		const fileArrayBuffer = await new Promise<ArrayBuffer>((resolve, reject) => {
			const reader = new FileReader();
			reader.onload = () => {
				if (reader.result instanceof ArrayBuffer)
					resolve(reader.result); else reject(new Error('FileReader返回的不是ArrayBuffer'));
			};
			reader.onerror = () => reject(reader.error || new Error('文件读取失败'));
			reader.readAsArrayBuffer(shellFile);
		});
		if (fileArrayBuffer.byteLength === 0)
			throw new Error('3D外壳文件数据为空');

		if (!silent)
			eda.sys_Message.showToastMessage(eda.sys_I18n.text('3D外壳文件获取成功: ${1} (${2} KB)', undefined, undefined, shellFile.name, (shellFile.size / 1024).toFixed(2)), ESYS_ToastMessageType.SUCCESS);

		const filename = shellFile.name.endsWith('.step') ? shellFile.name : `${shellFile.name}.step`;
		if (!silent)
			eda.sys_Message.showToastMessage(eda.sys_I18n.text('正在发送3D外壳到FreeCAD: ${1} KB', undefined, undefined, (fileArrayBuffer.byteLength / 1024).toFixed(2)), ESYS_ToastMessageType.INFO);
		await sendFileChunked(fileArrayBuffer, filename, true);
	}
	catch (error) {
		isExportingShell = false;
		if (!silent)
			eda.sys_Message.showToastMessage(eda.sys_I18n.text('导出3D外壳失败: ${1}', undefined, undefined, (error as Error).message), ESYS_ToastMessageType.ERROR);
		else
			console.error('[外壳刷新] 失败:', error);
	}
	finally {
		// 安全兜底：10秒后强制重置 isExportingShell，防止 import_complete 丢失导致卡死
		setTimeout(() => {
			if (isExportingShell) {
				console.log('[外壳刷新] isExportingShell 超时(10s)未收到import_complete，强制重置');
				isExportingShell = false;
				pendingShellRefresh = false;
				lastShellSyncAttemptTime = 0; // 超时后也重置节流时钟
			}
		}, 10000);
	}
}

// ==================== PCB同步 ====================

export async function enablePcbSync(): Promise<void> {
	console.log(`[PCB同步] ===== 开始启用 ===== ${stateSnapshot()}`);
	if (isPcbSyncEnabled()) {
		console.log(`[PCB同步] 已启用，跳过`);
		return;
	}

	if (!wsReady) {
		eda.sys_Message.showToastMessage(eda.sys_I18n.text('正在连接到FreeCAD服务器...'), ESYS_ToastMessageType.INFO);
		try {
			await connectToFreeCADAsync();
		}
		catch (error) {
			eda.sys_Message.showToastMessage(eda.sys_I18n.text('连接FreeCAD失败: ${1}', undefined, undefined, (error as Error).message), ESYS_ToastMessageType.ERROR);
			return;
		}
	}

	designatorToPrimitiveId.clear();
	primitiveIdToDesignator.clear();
	freecadLabelToDesignator.clear();

	let components: any[] = [];
	try {
		components = await eda.pcb_PrimitiveComponent.getAll();
		console.log(`[PCB同步] 获取到 ${components.length} 个元件`);
	}
	catch (error) {
		console.error('[PCB同步] 获取元件列表失败:', error);
		eda.sys_Message.showToastMessage(eda.sys_I18n.text('获取元件列表失败，无法启用PCB同步'), ESYS_ToastMessageType.ERROR);
		return;
	}

	if (components.length === 0) {
		console.log(`[PCB同步] 失败: components.length=0`);
		eda.sys_Message.showToastMessage(eda.sys_I18n.text('未找到任何元件，无法启用PCB同步'), ESYS_ToastMessageType.WARNING);
		return;
	}

	for (const comp of components) {
		const designator = comp.getState_Designator();
		const primitiveId = comp.getState_PrimitiveId();
		if (designator) {
			designatorToPrimitiveId.set(designator, primitiveId);
			primitiveIdToDesignator.set(primitiveId, designator);
		}
	}
	console.log(`[PCB同步] edaMap=${designatorToPrimitiveId.size}, 明细: [${[...designatorToPrimitiveId.keys()].join(', ')}]`);

	if (designatorToPrimitiveId.size === 0) {
		console.log(`[PCB同步] 失败: 所有元件位号为空`);
		eda.sys_Message.showToastMessage(eda.sys_I18n.text('没有元件有有效的位号，无法启用PCB同步'), ESYS_ToastMessageType.WARNING);
		return;
	}

	// 注册事件监听器（防重复，PCB同步和外壳同步共享）
	registerEventListeners();

	const { offsetX, offsetY } = await eda.pcb_Document.getCanvasOrigin();

	const componentData: Array<{ designator: string; x: number; y: number; rotation: number }> = [];
	for (const [designator, primitiveId] of designatorToPrimitiveId) {
		try {
			const comp = await eda.pcb_PrimitiveComponent.get(primitiveId);
			if (comp)
				componentData.push({ designator, x: (comp.getState_X() - offsetX) * MIL_TO_MM, y: (comp.getState_Y() - offsetY) * MIL_TO_MM, rotation: comp.getState_Rotation() });
		}
		catch (error) {
			console.error(`[PCB同步] 获取元件 ${designator} 位置失败:`, error);
		}
	}
	console.log(`[PCB同步] componentData=${componentData.length} 条`);

	if (componentData.length === 0) {
		console.log(`[PCB同步] 失败: 无法获取任何元件位置`);
		eda.sys_Message.showToastMessage(eda.sys_I18n.text('无法获取元件位置数据，无法启用PCB同步'), ESYS_ToastMessageType.ERROR);
		// 如果外壳同步也未启用，清除事件监听器
		if (!isShellSyncEnabled())
			unregisterEventListeners();
		return;
	}

	// 先标记启用，再发消息
	eda.sys_Storage.setExtensionUserConfig(STORAGE_KEY_PCB_SYNC, true);
	console.log(`[PCB同步] pcbSync=true, 准备发送build_mapping`);

	sendToFreeCAD({ type: 'build_mapping', components: componentData });
	console.log(`[PCB同步] build_mapping 已发送 (${componentData.length} 个元件)`);
	sendToFreeCAD({ type: 'enable_monitor' });
	console.log(`[PCB同步] enable_monitor 已发送`);

	eda.sys_Message.showToastMessage(
		eda.sys_I18n.text('PCB同步已启动。提示：请确保元件已解锁（选中所有元件→右键→解锁），否则FreeCAD拖动无法同步'),
		ESYS_ToastMessageType.SUCCESS,
	);
	console.log(`[PCB同步] ===== 启用完成 ===== ${stateSnapshot()}`);
}

export function disablePcbSync(): void {
	if (!isPcbSyncEnabled())
		return;
	eda.sys_Storage.setExtensionUserConfig(STORAGE_KEY_PCB_SYNC, false);
	console.log(`[PCB同步] ===== 停止 =====`);

	// 如果外壳同步也已关闭，清除共享资源
	if (!isShellSyncEnabled()) {
		unregisterEventListeners();
		sendToFreeCAD({ type: 'disable_monitor' });
	}

	designatorToPrimitiveId.clear();
	primitiveIdToDesignator.clear();
	freecadLabelToDesignator.clear();

	eda.sys_Message.showToastMessage(eda.sys_I18n.text('PCB同步已停止'), ESYS_ToastMessageType.INFO);
}

// ==================== 外壳同步 ====================

export async function enableShellSync(): Promise<void> {
	console.log(`[外壳同步] ===== 开始启用 ===== ${stateSnapshot()}`);
	if (isShellSyncEnabled()) {
		console.log(`[外壳同步] 已启用，跳过`);
		return;
	}

	if (!wsReady) {
		eda.sys_Message.showToastMessage(eda.sys_I18n.text('正在连接到FreeCAD服务器...'), ESYS_ToastMessageType.INFO);
		try {
			await connectToFreeCADAsync();
		}
		catch (error) {
			eda.sys_Message.showToastMessage(eda.sys_I18n.text('连接FreeCAD失败: ${1}', undefined, undefined, (error as Error).message), ESYS_ToastMessageType.ERROR);
			return;
		}
	}

	// 注册事件监听器（防重复，PCB同步和外壳同步共享）
	registerEventListeners();

	eda.sys_Storage.setExtensionUserConfig(STORAGE_KEY_SHELL_SYNC, true);
	console.log(`[外壳同步] shellSync=true`);

	// 启动看门狗定时器（仅检查 isExportingShell 超时，不触发同步）
	if (shellPollTimer)
		clearInterval(shellPollTimer);
	shellPollTimer = setInterval(() => {
		if (isExportingShell && shellExportStartTime > 0 && Date.now() - shellExportStartTime > 15000) {
			console.log(`[外壳看门狗] isExportingShell 卡住 ${Math.round((Date.now() - shellExportStartTime) / 1000)}s，强制重置`);
			isExportingShell = false;
			pendingShellRefresh = false;
			lastShellSyncAttemptTime = 0; // 看门狗重置后也重置节流时钟
		}
	}, 5000);
	console.log(`[外壳同步] 外壳看门狗已启动 (事件驱动同步, 5秒看门狗检查)`);

	// 初始同步一次外壳（后续靠 onPcbPrimitiveChange 事件驱动）
	scheduleShellRefresh();

	eda.sys_Message.showToastMessage(
		eda.sys_I18n.text('外壳同步已启动，修改3D外壳会自动同步到FreeCAD'),
		ESYS_ToastMessageType.SUCCESS,
	);
	console.log(`[外壳同步] ===== 启用完成 ===== ${stateSnapshot()}`);
}

export function disableShellSync(): void {
	if (!isShellSyncEnabled())
		return;
	eda.sys_Storage.setExtensionUserConfig(STORAGE_KEY_SHELL_SYNC, false);
	console.log(`[外壳同步] ===== 停止 =====`);

	// 停止外壳看门狗
	if (shellPollTimer) {
		clearInterval(shellPollTimer);
		shellPollTimer = null;
		console.log(`[外壳同步] 外壳看门狗已停止`);
	}
	lastShellFileSize = 0;
	lastShellFileContentPrefix = '';

	// 如果PCB同步也已关闭，清除共享资源
	if (!isPcbSyncEnabled()) {
		unregisterEventListeners();
		sendToFreeCAD({ type: 'disable_monitor' });
	}

	eda.sys_Message.showToastMessage(eda.sys_I18n.text('外壳同步已停止'), ESYS_ToastMessageType.INFO);
}

// ==================== 共享事件监听器管理 ====================

function registerEventListeners(): void {
	if (!eda.pcb_Event.isEventListenerAlreadyExist(BIDIRECTIONAL_LISTENER_ID)) {
		eda.pcb_Event.addPrimitiveEventListener(BIDIRECTIONAL_LISTENER_ID, 'all', onPcbPrimitiveChange);
		console.log(`[事件] 已注册 PrimitiveEventListener`);
	}
	if (!eda.pcb_Event.isEventListenerAlreadyExist(BIDIRECTIONAL_MOUSE_ID)) {
		eda.pcb_Event.addMouseEventListener(BIDIRECTIONAL_MOUSE_ID, 'selected', onPcbMouseSelect);
		console.log(`[事件] 已注册 MouseEventListener`);
	}
}

function unregisterEventListeners(): void {
	try { eda.pcb_Event.removeEventListener(BIDIRECTIONAL_LISTENER_ID); }
	catch {}
	try { eda.pcb_Event.removeEventListener(BIDIRECTIONAL_MOUSE_ID); }
	catch {}
	console.log(`[事件] 已注销事件监听器`);
}

async function handleMappingResult(mapping: Array<{ designator: string; freecadLabel: string }>): Promise<void> {
	console.log(`[双向] 收到mapping_result: ${mapping?.length || 0} 条匹配, ${stateSnapshot()}`);
	freecadLabelToDesignator.clear();
	for (const item of mapping) {
		freecadLabelToDesignator.set(item.freecadLabel, item.designator);
		console.log(`[双向]   ${item.freecadLabel} <-> ${item.designator}`);
	}

	// 自愈：如果 edaMap 为空但 mapping 有结果，从 EDA API 重建
	if (mapping.length > 0) {
		console.log(`[双向] 开始自愈检查, edaMap=${designatorToPrimitiveId.size}, pcbSync=${isPcbSyncEnabled()}`);
		const designators = new Set(mapping.map(m => m.designator));
		try {
			const components = await eda.pcb_PrimitiveComponent.getAll();
			let rebuilt = 0;
			for (const comp of components) {
				const d = comp.getState_Designator();
				const pid = comp.getState_PrimitiveId();
				if (d && designators.has(d)) {
					designatorToPrimitiveId.set(d, pid);
					primitiveIdToDesignator.set(pid, d);
					rebuilt++;
				}
			}
			console.log(`[双向] 重建完成: edaMap=${rebuilt}, ${stateSnapshot()}`);

			// 同步状态只由用户操作控制，自愈不触碰
			if (isAnySyncEnabled()) {
				if (!eda.pcb_Event.isEventListenerAlreadyExist(BIDIRECTIONAL_LISTENER_ID)) {
					eda.pcb_Event.addPrimitiveEventListener(BIDIRECTIONAL_LISTENER_ID, 'all', onPcbPrimitiveChange);
					console.log(`[双向] 自愈: 补注册PrimitiveEventListener`);
				}
				if (!eda.pcb_Event.isEventListenerAlreadyExist(BIDIRECTIONAL_MOUSE_ID)) {
					eda.pcb_Event.addMouseEventListener(BIDIRECTIONAL_MOUSE_ID, 'selected', onPcbMouseSelect);
					console.log(`[双向] 自愈: 补注册MouseEventListener`);
				}
			}
			else {
				console.log(`[双向] 同步未启用，跳过listener恢复`);
			}
		}
		catch (e) { console.error(`[双向] 重建失败:`, e); }
	}

	console.log(`[双向] 映射处理完毕, ${stateSnapshot()}`);
	if (mapping.length === 0)
		eda.sys_Message.showToastMessage(eda.sys_I18n.text('未匹配到任何元件，建议先导出模型再启用双向交互'), ESYS_ToastMessageType.WARNING);
}

// EDA → FreeCAD
function onPcbPrimitiveChange(eventType: string, props: any[]): void {
	for (const prop of props) {
		const designator
			= prop.designator
				|| prop.parentComponentDesignator
				|| primitiveIdToDesignator.get(prop.primitiveId)
				|| primitiveIdToDesignator.get(prop.parentComponentPrimitiveId);
		if (!designator) {
			// 非元件图元修改 - 可能是3D外壳，防抖刷新
			if (isShellSyncEnabled() && (eventType === 'move' || eventType === 'modify'))
				scheduleShellRefresh();
			continue;
		}
		if (!isPcbSyncEnabled())
			continue;
		if (eventType === 'move' || eventType === 'modify')
			syncPositionToFreecad(prop.primitiveId, designator);
		else if (eventType === 'delete')
			sendToFreeCAD({ type: 'delete_object', designator });
	}
}

const SHELL_SYNC_THROTTLE_MS = 3000; // 最小同步间隔：3秒，防止事件循环触发导致无限同步
let lastShellSyncAttemptTime = 0;

function scheduleShellRefresh(): void {
	if (shellRefreshTimer)
		clearTimeout(shellRefreshTimer);
	// 1s debounce：用户持续修改时只在停止后触发一次
	shellRefreshTimer = setTimeout(async () => {
		shellRefreshTimer = null;
		if (!isShellSyncEnabled() || !wsReady)
			return;

		// 节流：距上次同步不足3秒则延迟到3秒后再触发
		const elapsed = Date.now() - lastShellSyncAttemptTime;
		if (elapsed < SHELL_SYNC_THROTTLE_MS) {
			const wait = SHELL_SYNC_THROTTLE_MS - elapsed;
			setTimeout(() => scheduleShellRefresh(), wait);
			return;
		}

		if (isExporting || isExportingShell) {
			// 正在导出中，标记待刷新，导出完成后自动重试
			pendingShellRefresh = true;
			return;
		}
		// 注意：lastShellSyncAttemptTime 在 exportShellToFreeCAD 内部实际发送时才更新
		// 这样指纹匹配（内容未变）时不会重置节流时钟
		try {
			// 静默模式：不弹toast，仅内容变化时才同步
			await exportShellToFreeCAD(true);
		}
		catch (error) {
			console.error('[外壳刷新] 失败:', error);
		}
	}, 1000);
}

async function syncPositionToFreecad(primitiveId: string, oldDesignator: string): Promise<void> {
	try {
		const targetId = designatorToPrimitiveId.get(oldDesignator) || primitiveId;
		const comp = await eda.pcb_PrimitiveComponent.get(targetId);
		if (!comp)
			return;

		const currentDesignator = comp.getState_Designator();
		if (!currentDesignator)
			return;

		if (currentDesignator !== oldDesignator) {
			designatorToPrimitiveId.delete(oldDesignator);
			designatorToPrimitiveId.set(currentDesignator, targetId);
			primitiveIdToDesignator.set(targetId, currentDesignator);
			sendToFreeCAD({ type: 'rename_designator', old: oldDesignator, new: currentDesignator });
		}

		const { offsetX: oX, offsetY: oY } = await eda.pcb_Document.getCanvasOrigin();
		sendToFreeCAD({ type: 'position_update', designator: currentDesignator, x: (comp.getState_X() - oX) * MIL_TO_MM, y: (comp.getState_Y() - oY) * MIL_TO_MM, rotation: comp.getState_Rotation() });
	}
	catch (error) { console.error('[双向] 同步位置失败:', error); }
}

async function onPcbMouseSelect(eventType: string, props: any[]): Promise<void> {
	if (!isPcbSyncEnabled() || !props || props.length === 0)
		return;
	try {
		const designator = props[0].parentComponentDesignator || props[0].designator;
		if (designator)
			sendToFreeCAD({ type: 'cross_probe', designator });
	}
	catch (error) { console.error('[双向] 交叉定位失败:', error); }
}

// FreeCAD → EDA
async function handlePositionUpdateFromFreecad(message: any): Promise<void> {
	console.log(`[FC→EDA] position_update: designator=${message.designator}, x=${message.x}, y=${message.y}`);
	if (!isPcbSyncEnabled()) {
		console.log(`[FC→EDA] 跳过: pcbSync=false, ${stateSnapshot()}`);
		return;
	}
	const designator = message.designator;
	if (!designator)
		return;

	// 先从缓存查找，找不到则动态查找
	let primitiveId = designatorToPrimitiveId.get(designator);
	if (!primitiveId) {
		console.log(`[FC→EDA] edaMap中未找到 "${designator}"，尝试动态查找...`);
		try {
			const components = await eda.pcb_PrimitiveComponent.getAll();
			for (const comp of components) {
				if (comp.getState_Designator() === designator) {
					primitiveId = comp.getState_PrimitiveId();
					designatorToPrimitiveId.set(designator, primitiveId);
					primitiveIdToDesignator.set(primitiveId, designator);
					console.log(`[FC→EDA] 动态查找成功: ${designator} -> ${primitiveId}`);
					break;
				}
			}
		}
		catch (e) { console.error(`[FC→EDA] 动态查找失败:`, e); }
	}
	if (!primitiveId) {
		console.log(`[FC→EDA] 彻底找不到: ${designator}`);
		return;
	}
	try {
		const comp = await eda.pcb_PrimitiveComponent.get(primitiveId);
		if (!comp)
			return;
		const { offsetX: rX, offsetY: rY } = await eda.pcb_Document.getCanvasOrigin();
		comp.setState_X(message.x * MM_TO_MIL + rX);
		comp.setState_Y(message.y * MM_TO_MIL + rY);
		comp.setState_Rotation(message.rotation);
		await comp.done();
		console.log(`[FC→EDA] 位置更新成功: ${designator}`);
	}
	catch (error) { console.error('[FC→EDA] 位置更新异常:', error); }
}

async function handleCrossProbeFromFreecad(message: any): Promise<void> {
	console.log(`[FC→EDA] cross_probe: designator=${message.designator}`);
	if (!isPcbSyncEnabled()) {
		console.log(`[FC→EDA] 跳过: pcbSync=false, ${stateSnapshot()}`);
		return;
	}
	const designator = message.designator;
	if (!designator) {
		console.log(`[FC→EDA] 跳过: designator为空`);
		return;
	}
	console.log(`[FC→EDA] 执行交叉定位: ${designator}`);
	try {
		await eda.pcb_SelectControl.doCrossProbeSelect([designator], undefined, undefined, true, true);
		if (message.x !== undefined && message.y !== undefined)
			await eda.pcb_Document.navigateToCoordinates(message.x * MM_TO_MIL, message.y * MM_TO_MIL);
		console.log(`[FC→EDA] 交叉定位成功: ${designator}`);
	}
	catch (error) { console.error('[FC→EDA] 交叉定位异常:', error); }
}

async function handleDeleteFromFreecad(message: any): Promise<void> {
	console.log(`[FC→EDA] delete: designator=${message.designator}`);
	if (!isPcbSyncEnabled()) {
		console.log(`[FC→EDA] 跳过: pcbSync=false, ${stateSnapshot()}`);
		return;
	}
	const designator = message.designator;
	if (!designator) {
		console.log(`[FC→EDA] 跳过: designator为空`);
		return;
	}
	const primitiveId = designatorToPrimitiveId.get(designator);
	if (!primitiveId) {
		console.log(`[FC→EDA] 跳过: edaMap中未找到 "${designator}"`);
		return;
	}
	try {
		await eda.pcb_PrimitiveComponent.delete([primitiveId]);
		designatorToPrimitiveId.delete(designator);
		primitiveIdToDesignator.delete(primitiveId);
		console.log(`[FC→EDA] 删除成功: ${designator}`);
	}
	catch (error) { console.error('[FC→EDA] 删除异常:', error); }
}

function sendToFreeCAD(data: Record<string, any>): void {
	try { eda.sys_WebSocket.send(FREECAD_WEBSOCKET_ID, JSON.stringify(data)); }
	catch (error) { console.error('[发送失败]', error); wsReady = false; }
}

// ==================== 断开连接 ====================

export function disconnectFreeCAD(): void {
	if (isPcbSyncEnabled())
		disablePcbSync();
	if (isShellSyncEnabled())
		disableShellSync();
	if (!wsReady) {
		eda.sys_Message.showToastMessage(eda.sys_I18n.text('未连接到FreeCAD服务器'), ESYS_ToastMessageType.INFO);
		return;
	}
	try {
		eda.sys_WebSocket.close(FREECAD_WEBSOCKET_ID, 1000, '用户主动断开连接');
		wsReady = false;
		isExporting = false;
		isExportingShell = false;
		console.log(`[连接] 已断开`);
		eda.sys_Message.showToastMessage(eda.sys_I18n.text('已断开与FreeCAD的连接'), ESYS_ToastMessageType.INFO);
	}
	catch (error) {
		eda.sys_Message.showToastMessage(eda.sys_I18n.text('断开连接失败: ${1}', undefined, undefined, (error as Error).message), ESYS_ToastMessageType.ERROR);
	}
}

export function checkFreeCADConnection(): void {
	console.log(`[检查] ${stateSnapshot()}`);
	eda.sys_Message.showToastMessage(
		eda.sys_I18n.text('FreeCAD连接状态: ${1}', undefined, undefined, wsReady ? eda.sys_I18n.text('已连接') : eda.sys_I18n.text('未连接')),
		wsReady ? ESYS_ToastMessageType.SUCCESS : ESYS_ToastMessageType.WARNING,
	);
}

// ==================== 保存FreeCAD脚本 ====================

export async function copyFreeCADScript(): Promise<void> {
	const text = freecadScriptContent as string;
	if (!text) {
		eda.sys_Message.showToastMessage(eda.sys_I18n.text('脚本内容为空'), ESYS_ToastMessageType.ERROR);
		return;
	}
	try {
		const blob = new Blob([text], { type: 'text/x-python' });
		await eda.sys_FileSystem.saveFile(blob, 'Interactive-with-easyeda.py');
		eda.sys_Message.showToastMessage(
			eda.sys_I18n.text('FreeCAD脚本已保存，请在FreeCAD中打开该文件运行'),
			ESYS_ToastMessageType.SUCCESS,
		);
	}
	catch (error) {
		eda.sys_Message.showToastMessage(
			eda.sys_I18n.text('保存脚本失败: ${1}', undefined, undefined, (error as Error).message),
			ESYS_ToastMessageType.ERROR,
		);
	}
}
