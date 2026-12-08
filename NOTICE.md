# 第三方代码与许可声明

本项目整体许可见 [LICENSE](LICENSE)。下面列出用到的第三方实现和它们的许可。

## XHTTP packet-up 传输

`xhttp.js` 的 XHTTP 会话、上行 POST 分片、下行 GET 长连接和 VLESS 转发思路，参考并改编自：

- **eooce/serverless-xhttp** — <https://github.com/eooce/serverless-xhttp>
- Copyright (c) 2025 eooce
- MIT License

XHTTP 传输协议本身由 XTLS/Xray-core 定义，协议说明见 <https://xtls.github.io/config/transports/splithttp.html>。本项目没有复制 Xray-core 的代码。

```text
MIT License

Copyright (c) 2025 eooce

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## 优选与订阅

优选地址、订阅格式和 CFnew 变量名移植自 [byJoey/cfnew-panel](https://github.com/byJoey/cfnew-panel)，遵循该项目的许可，见 [LICENSE](LICENSE)。
