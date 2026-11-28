"use client";
/* eslint-disable @next/next/no-img-element -- 本地 qrcode 生成的 Data URL 直接使用原生 img 展示 */

import { useState, useCallback } from "react";
import QRCode from "qrcode";

// 纯前端离线 QR Code 生成器（支持文本/URL/WiFi/vCard、自定义尺寸与容错率，零外站请求）

type QRMode = "text" | "url" | "wifi" | "vcard";
type ErrorLevel = "L" | "M" | "Q" | "H";

const modes: { id: QRMode; label: string; icon: string }[] = [
  { id: "text", label: "文本", icon: "📝" },
  { id: "url", label: "链接", icon: "🔗" },
  { id: "wifi", label: "WiFi", icon: "📶" },
  { id: "vcard", label: "名片", icon: "👤" },
];

const SIZE_OPTIONS = [200, 320, 512, 800] as const;

function buildContent(mode: QRMode, fields: Record<string, string>): string {
  switch (mode) {
    case "text":
      return fields.text || "";
    case "url":
      return fields.url || "";
    case "wifi":
      return `WIFI:T:${fields.encryption || "WPA"};S:${fields.ssid || ""};P:${fields.password || ""};H:${fields.hidden === "true" ? "true" : "false"};;`;
    case "vcard":
      return [
        "BEGIN:VCARD",
        "VERSION:3.0",
        fields.name ? `FN:${fields.name}` : "",
        fields.org ? `ORG:${fields.org}` : "",
        fields.tel ? `TEL:${fields.tel}` : "",
        fields.email ? `EMAIL:${fields.email}` : "",
        fields.url ? `URL:${fields.url}` : "",
        "END:VCARD",
      ]
        .filter(Boolean)
        .join("\n");
    default:
      return "";
  }
}

export default function QRCodeApp() {
  const [mode, setMode] = useState<QRMode>("text");
  const [fields, setFields] = useState<Record<string, string>>({ text: "" });
  const [size, setSize] = useState<number>(320);
  const [ecLevel, setEcLevel] = useState<ErrorLevel>("M");
  const [qrUrl, setQrUrl] = useState("");
  const [copied, setCopied] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [history, setHistory] = useState<
    { content: string; url: string; size: number; time: number }[]
  >([]);

  const updateField = (key: string, value: string) => {
    setFields((prev) => ({ ...prev, [key]: value }));
  };

  const generate = useCallback(async () => {
    const content = buildContent(mode, fields);
    if (!content.trim()) return;
    setErrorMsg(null);
    try {
      const dataUrl = await QRCode.toDataURL(content, {
        width: size,
        margin: 2,
        errorCorrectionLevel: ecLevel,
        color: {
          dark: "#0f172a",
          light: "#ffffff",
        },
      });
      setQrUrl(dataUrl);
      setHistory((h) =>
        [{ content, url: dataUrl, size, time: Date.now() }, ...h].slice(0, 10),
      );
    } catch {
      setErrorMsg("内容过长或编码失败，请精简文本或调低容错等级");
    }
  }, [mode, fields, size, ecLevel]);

  const handleCopy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {}
  };

  const handleDownload = () => {
    if (!qrUrl) return;
    const link = document.createElement("a");
    link.href = qrUrl;
    link.download = `qrcode-${size}px.png`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const setModeAndReset = (m: QRMode) => {
    setMode(m);
    setQrUrl("");
    setErrorMsg(null);
    switch (m) {
      case "text":
        setFields({ text: "" });
        break;
      case "url":
        setFields({ url: "" });
        break;
      case "wifi":
        setFields({ ssid: "", password: "", encryption: "WPA", hidden: "false" });
        break;
      case "vcard":
        setFields({ name: "", org: "", tel: "", email: "", url: "" });
        break;
    }
  };

  return (
    <div className="flex flex-col h-full">
      {/* 模式选择 */}
      <div className="flex gap-1 mb-2.5">
        {modes.map((m) => (
          <button
            key={m.id}
            type="button"
            onClick={() => setModeAndReset(m.id)}
            className={`flex-1 py-1.5 rounded-lg text-[10px] font-bold transition-colors ${
              mode === m.id
                ? "bg-indigo-500 text-white"
                : "bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400"
            }`}
          >
            {m.icon} {m.label}
          </button>
        ))}
      </div>

      {/* 输入表单 */}
      <div className="mb-2.5">
        {mode === "text" && (
          <textarea
            value={fields.text || ""}
            onChange={(e) => updateField("text", e.target.value)}
            placeholder="输入文本内容..."
            rows={3}
            className="w-full text-xs px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-200 outline-none focus:border-indigo-400 resize-none"
          />
        )}
        {mode === "url" && (
          <input
            type="url"
            value={fields.url || ""}
            onChange={(e) => updateField("url", e.target.value)}
            placeholder="https://example.com"
            className="w-full text-xs px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-200 outline-none focus:border-indigo-400"
          />
        )}
        {mode === "wifi" && (
          <div className="space-y-1.5">
            <input
              type="text"
              value={fields.ssid || ""}
              onChange={(e) => updateField("ssid", e.target.value)}
              placeholder="WiFi 名称 (SSID)"
              className="w-full text-xs px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-200 outline-none focus:border-indigo-400"
            />
            <input
              type="text"
              value={fields.password || ""}
              onChange={(e) => updateField("password", e.target.value)}
              placeholder="密码"
              className="w-full text-xs px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-200 outline-none focus:border-indigo-400"
            />
            <div className="flex gap-2">
              <select
                value={fields.encryption || "WPA"}
                onChange={(e) => updateField("encryption", e.target.value)}
                className="flex-1 text-xs px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-200 outline-none"
              >
                <option value="WPA">WPA/WPA2</option>
                <option value="WEP">WEP</option>
                <option value="">无密码</option>
              </select>
            </div>
          </div>
        )}
        {mode === "vcard" && (
          <div className="space-y-1.5">
            <input
              type="text"
              value={fields.name || ""}
              onChange={(e) => updateField("name", e.target.value)}
              placeholder="姓名"
              className="w-full text-xs px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-200 outline-none focus:border-indigo-400"
            />
            <input
              type="text"
              value={fields.tel || ""}
              onChange={(e) => updateField("tel", e.target.value)}
              placeholder="电话"
              className="w-full text-xs px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-200 outline-none focus:border-indigo-400"
            />
            <input
              type="email"
              value={fields.email || ""}
              onChange={(e) => updateField("email", e.target.value)}
              placeholder="邮箱"
              className="w-full text-xs px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-200 outline-none focus:border-indigo-400"
            />
          </div>
        )}
      </div>

      {/* 导出分辨率与容错率选择 */}
      <div className="mb-2.5 flex items-center gap-2">
        <select
          value={size}
          onChange={(e) => setSize(Number(e.target.value))}
          aria-label="二维码像素尺寸"
          className="flex-1 text-[11px] px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 outline-none"
        >
          {SIZE_OPTIONS.map((s) => (
            <option key={s} value={s}>
              尺寸 {s}×{s} px
            </option>
          ))}
        </select>
        <select
          value={ecLevel}
          onChange={(e) => setEcLevel(e.target.value as ErrorLevel)}
          aria-label="二维码容错等级"
          className="text-[11px] px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 outline-none"
        >
          <option value="L">容错 L (7%)</option>
          <option value="M">容错 M (15%)</option>
          <option value="Q">容错 Q (25%)</option>
          <option value="H">容错 H (30%)</option>
        </select>
      </div>

      {/* 生成按钮 */}
      <button
        type="button"
        onClick={() => void generate()}
        className="w-full py-2 rounded-xl bg-indigo-500 text-white font-bold text-xs hover:bg-indigo-600 transition-colors mb-2.5"
      >
        本地生成二维码
      </button>

      {errorMsg && (
        <p className="mb-2 text-[11px] text-rose-500 text-center">{errorMsg}</p>
      )}

      {/* 二维码展示 */}
      {qrUrl ? (
        <div className="flex-1 flex flex-col items-center">
          <div className="bg-white rounded-xl p-3 mb-2 shadow-sm">
            <img src={qrUrl} alt="QR Code" className="w-40 h-40" />
          </div>
          <div className="flex gap-2 w-full">
            <button
              type="button"
              onClick={handleDownload}
              className="flex-1 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-bold hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors"
            >
              下载 PNG ({size}px)
            </button>
            <button
              type="button"
              onClick={() => handleCopy(buildContent(mode, fields))}
              className="flex-1 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-bold hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors"
            >
              {copied ? "已复制 ✓" : "复制内容"}
            </button>
          </div>

          {/* 历史 */}
          {history.length > 1 && (
            <div className="w-full mt-2 border-t border-slate-100 dark:border-slate-800 pt-2">
              <div className="text-[10px] font-bold text-slate-400 dark:text-slate-500 mb-1">
                历史记录
              </div>
              {history.slice(1).map((h, i) => (
                <div key={i} className="flex items-center gap-2 py-0.5">
                  <span className="text-[10px] text-slate-500 dark:text-slate-400 flex-1 truncate">
                    {h.content}
                  </span>
                  <button
                    type="button"
                    onClick={() => setQrUrl(h.url)}
                    className="text-[9px] text-indigo-500 font-bold"
                  >
                    重用
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="flex-1 flex items-center justify-center text-slate-300 dark:text-slate-600 text-xs">
          输入内容后离线生成二维码
        </div>
      )}
    </div>
  );
}
