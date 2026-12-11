<template>
  <div class="app-shell">
    <aside class="app-side">
      <h1 class="app-title">合同审阅编辑台</h1>
      <nav class="nav-list">
        <RouterLink v-for="item in navItems" :key="item.path" :to="item.path" class="nav-item">
          {{ item.label }}
        </RouterLink>
      </nav>
    </aside>
    <main class="app-main">
      <header class="app-head">
        <span class="head-desc">编辑合同条款，批注风险点与修改建议，保存后可按版本对照审阅结果。</span>
      </header>
      <RouterView :key="$route.path" />
    </main>
  </div>
</template>

<script setup lang="ts">
const navItems = [{ label: "运营概览", path: "/" }, { label: "合同材料流转", path: "/circulation" }, { label: "交付件查验", path: "/delivery-reader" }, { label: "冷档恢复", path: "/cold-recovery" }, { label: "条款编辑", path: "/clause" }, { label: "风险标注", path: "/risk" }, { label: "修改建议", path: "/revision" }, { label: "版本对照", path: "/diff" }, { label: "签约主体", path: "/party" }, { label: "审批流转", path: "/approval" }, { label: "合同模板", path: "/template" }, { label: "谈判记录", path: "/negotiation" }, { label: "签署登记", path: "/signing" }, { label: "归档管理", path: "/archive" }, { label: "补充协议", path: "/amend" }, { label: "到期提醒", path: "/expiry" }, { label: "争议记录", path: "/dispute" }, { label: "见证记录", path: "/witness" }, { label: "合规审查", path: "/compliance" }, { label: "用印登记", path: "/seal" }, { label: "案件交接", path: "/handover" }, { label: "审阅汇总", path: "/summary" }]
</script>
