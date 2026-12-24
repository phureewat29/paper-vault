# Models

Rectification runs these on the user's machine, with ONNX Runtime Web 1.31.1 (MIT, Microsoft). Each file is as its authors published it.

| File                       | Finds                  | Model                                                                                   | Licence of the weights                                                                        | SHA-256                                                            |
| -------------------------- | ---------------------- | --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `docaligner-lcnet100.onnx` | a page's corners       | [DocAligner](https://github.com/DocsaidLab/DocAligner) `lcnet100_h_e_bifpn_256`         | Apache-2.0, [confirmed by its maintainer](https://github.com/DocsaidLab/DocAligner/issues/13) | `f4117b786e3a18470f3865c93f3c2bd69d9b998edd60f385574a5c665e79594e` |
| `doccornernet-lean.onnx`   | the same, as a check   | DocCornerNet LEAN, from [scanic](https://github.com/marquaye/scanic)                    | MIT                                                                                           | `4882f465e4fc57b6b1ade4d50efe0f245fd73e5bb294f74f2d97256ca4fcf48c` |
| `pp-lcnet-doc-ori.onnx`    | which way up a page is | [PP-LCNet_x1_0_doc_ori](https://huggingface.co/PaddlePaddle/PP-LCNet_x1_0_doc_ori_onnx) | Apache-2.0                                                                                    | `af9a0a4f317ff0709ce752067807f819cb15d883f8ecad89f28df1c6ee2d9c92` |

These licences cover the weights. DocAligner's authors say they cannot speak for the pictures it was trained on, and some of DocCornerNet's training sets state no clear licence.

The texts of the licences are beside this file: `LICENSE-APACHE-2.0.txt`, `LICENSE-doccornernet-lean.txt` and `LICENSE-onnxruntime-web.txt`.
