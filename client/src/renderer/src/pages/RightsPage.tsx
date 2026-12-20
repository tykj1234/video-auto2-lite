// 作品权属页（两端共用）：展示权属协议。
import { RIGHTS_SECTIONS } from './rightsSections'

export function RightsPage() {
  return (
    <section className="page narrow">
      <div className="page-head">
        <div>
          <h1>生成作品权属协议</h1>
          <p>更新日期：2026-12-08</p>
        </div>
      </div>
      <div className="card form-card legal-doc">
        <div className="legal-meta">
          <span>发布方：卧龙AI 项目</span>
          <span>更新日期：2026-12-08</span>
        </div>
        <p>
          本协议用于公示 卧龙AI 在内容输入、视频生成和成片使用方面的权属边界与使用规则。
          卧龙AI 是本地客户端软件，视频生成由用户选择的供应商/模型服务完成；涉及第三方服务的
          权利与义务，以对应服务商的条款为准。
        </p>
        {RIGHTS_SECTIONS.map((section) => (
          <div className="legal-section" key={section.title}>
            <h2>{section.title}</h2>
            {section.paragraphs?.map((paragraph) => (
              <p key={paragraph}>{paragraph}</p>
            ))}
            {section.bullets && (
              <ul>
                {section.bullets.map((item) => <li key={item}>{item}</li>)}
              </ul>
            )}
          </div>
        ))}
        <div className="notice">
          本协议是产品层面的权属与使用公示，不构成对第三方模型、上游服务或任何素材权利的额外授权，
          也不替代正式的用户服务协议、隐私政策或律师意见。
        </div>
      </div>
    </section>
  )
}
