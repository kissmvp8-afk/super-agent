# 官方 SDK 可选解密与本地测试向量

## 状态必须区分

本轮新增可选解码器 `OfficialSDKDecryptor`，按官方公开接口调用 `lark_oapi.core.utils.AESCipher(key).decrypt_str(ciphertext)`，可注入现有 `LarkHTTPVerifier(decrypt=...)`。没有复制 SDK 源码或自己实现生产 AES，没有自动安装、发网络请求、配置凭据或部署。

当前执行环境没有 `lark_oapi` 与其 `Crypto`（pycryptodome）依赖。因此 **真实官方 SDK 互通没有完成**，对应 3 项集成测试明确 skipped，不计入已验证能力。其余 6 项包装边界测试及 1 项独立加密向量检验通过。后续只有在获准、经过依赖审计的 SDK 环境内真正运行这些测试，才能说 SDK 互通通过。

## 官方核查与版本约束

只读核查官方 Python SDK 固定提交 `0d9749a4728446a0ffa2e8374b37b5e1ce1cfd9c`：

- [解码接口及实现](https://github.com/larksuite/oapi-sdk-python/blob/0d9749a4728446a0ffa2e8374b37b5e1ce1cfd9c/lark_oapi/core/utils/decryptor.py)
- [公开导出](https://github.com/larksuite/oapi-sdk-python/blob/0d9749a4728446a0ffa2e8374b37b5e1ce1cfd9c/lark_oapi/core/utils/__init__.py)
- [该源码版本常量 1.7.5](https://github.com/larksuite/oapi-sdk-python/blob/0d9749a4728446a0ffa2e8374b37b5e1ce1cfd9c/lark_oapi/core/const.py)
- [MIT 许可声明及依赖声明](https://github.com/larksuite/oapi-sdk-python/blob/0d9749a4728446a0ffa2e8374b37b5e1ce1cfd9c/setup.py)

适配仅接受 lark-oapi 元数据版本 1.7.5；缺失、版本不符或 AES 传递依赖不可用都会拒绝，不自动降级。此版本检查只约束 API 兼容性，不证明来源、文件完整性或该 PyPI 版本等同上述 Git commit。尚未下载或核验发行包、hash/锁文件、传递依赖许可和漏洞；上线前应另行验证。源码声明 requests、requests_toolbelt、pycryptodome、websockets、httpx 等依赖，不能把本项目仍为纯标准库描述套用于启用 SDK 后的环境。

## 固定合成向量

`tests/fixtures/lark-encrypted-events.json` 内全部是公开测试字符串，不是真实凭据或客户资料。包含 challenge 和普通消息各一个向量，使用既有 cryptography 依赖独立生成：SHA256(测试 Encrypt Key) 作 AES-256 key，固定测试 IV、CBC、PKCS7、Base64(IV+ciphertext)。固定 IV 仅用于可重复测试，不能用于生产加密。

向量运行时不需要再生成。独立检验使用现有 cryptography 解密并逐字比对预期明文；这验证向量与协议形状，不是官方 SDK 的运行证据。

可选 SDK 集成测试在依赖存在时会运行：

1. 官方 SDK 解出两个独立向量。
2. 加密 challenge 经 token 校验返回 challenge。
3. 已签名加密消息经 SDK 解密进入持久收件箱，并验证原文和重复回调幂等。

没有 SDK 时上述三项明确 skip。有包但版本不匹配或依赖坏掉时失败，不掩盖为成功。包装层还严格拒绝非标准 Base64、无效密文长度及非法明文，异常不包含测试或真实密钥。

运行：`python -m unittest tests.test_lark_sdk_decryptor -v`。
