; 安装向导品牌信息：开发方署名与官网。
; 本文件由 tauri.conf.json 的 bundle.windows.nsis.installerHooks 引入，
; 引入位置在 MUI2 之后、各页面宏之前，因此这里的 !define 会作用到欢迎页与完成页。

!define MUI_WELCOMEPAGE_TEXT "欢迎安装 Zebby。$\r$\n$\r$\n本软件由西安栈上月明软件科技有限公司开发并提供支持。$\r$\n官方网站：https://zsoftym.com/$\r$\n$\r$\n下一步将显示最终用户许可协议与隐私说明，勾选同意后方可继续安装。"

; 许可页：必须勾选同意才能点击“下一步”（MUI2 会据此禁用下一步按钮）
!define MUI_LICENSEPAGE_CHECKBOX
!define MUI_LICENSEPAGE_CHECKBOX_TEXT "我已阅读并同意上述《最终用户许可协议与隐私说明》"
!define MUI_LICENSEPAGE_TEXT_BOTTOM "请勾选下方选项；未勾选时无法继续安装。"

; 完成页底部的可点击官网链接（NSIS 会用系统默认浏览器打开）
!define MUI_FINISHPAGE_LINK "西安栈上月明软件科技有限公司 · zsoftym.com"
!define MUI_FINISHPAGE_LINK_LOCATION "https://zsoftym.com/"
