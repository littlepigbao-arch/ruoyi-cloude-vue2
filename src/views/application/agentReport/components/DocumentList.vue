<template>
  <aside class="doc-sidebar">
    <div class="doc-sidebar__header">
      <div class="doc-sidebar__title">
        <i class="el-icon-folder-opened"></i>
        <span>文档列表</span>
        <span class="doc-sidebar__count">{{ documents.length }}</span>
      </div>
      <div class="doc-sidebar__header-actions">
        <el-tooltip content="刷新列表" placement="bottom">
          <el-button
            type="text"
            icon="el-icon-refresh"
            size="mini"
            class="doc-sidebar__icon-btn"
            aria-label="刷新文档列表"
            @click="$emit('refresh')"
          />
        </el-tooltip>
        <el-tooltip content="收起文档列表" placement="bottom">
          <el-button
            type="text"
            icon="el-icon-d-arrow-left"
            size="mini"
            class="doc-sidebar__icon-btn"
            aria-label="收起文档列表"
            @click="$emit('toggle-collapse')"
          />
        </el-tooltip>
      </div>
    </div>

    <div class="doc-sidebar__search">
      <el-input
        v-model="keyword"
        size="mini"
        clearable
        prefix-icon="el-icon-search"
        placeholder="搜索文档..."
        aria-label="搜索文档"
      />
    </div>

    <div class="doc-sidebar__body">
      <div v-if="documents.length === 0" class="doc-sidebar__empty">
        <i class="el-icon-document-remove"></i>
        <p>暂无文档</p>
      </div>
      <div v-else-if="filteredDocuments.length === 0" class="doc-sidebar__empty">
        <i class="el-icon-search"></i>
        <p>未找到匹配文档</p>
      </div>

      <div
        v-for="doc in filteredDocuments"
        :key="doc.workbookId"
        class="doc-item"
        :class="{ 'doc-item--active': isActive(doc) }"
        @click="$emit('select', doc)"
      >
        <button
          type="button"
          class="doc-item__main"
          :aria-current="isActive(doc) ? 'true' : null"
          @click.stop="$emit('select', doc)"
        >
          <span class="doc-item__name" :title="doc.name">{{ doc.name }}</span>
          <span class="doc-item__meta">
            <span
              class="doc-item__badge"
              :class="doc.type === 'imported' ? 'doc-item__badge--imported' : 'doc-item__badge--created'"
            >
              {{ doc.type === 'imported' ? '导入' : '新建' }}
            </span>
            <span class="doc-item__time">{{ formatTime(doc.updateTime || doc.createTime) }}</span>
          </span>
        </button>
        <div class="doc-item__actions">
          <el-tooltip content="重命名" placement="top">
            <el-button
              type="text"
              icon="el-icon-edit"
              size="mini"
              class="doc-item__rename"
              :aria-label="'重命名 ' + doc.name"
              @click.stop="$emit('rename', doc)"
            />
          </el-tooltip>
          <el-tooltip content="删除" placement="top">
            <el-button
              type="text"
              icon="el-icon-delete"
              size="mini"
              class="doc-item__del"
              :aria-label="'删除 ' + doc.name"
              @click.stop="$emit('delete', doc)"
            />
          </el-tooltip>
        </div>
      </div>
    </div>
  </aside>
</template>

<script>
export default {
  name: 'DocumentList',
  props: {
    documents: { type: Array, default: () => [] },
    activeId: { type: [Number, String], default: null }
  },
  data() {
    return {
      keyword: ''
    }
  },
  computed: {
    filteredDocuments() {
      const q = (this.keyword || '').trim().toLowerCase()
      if (!q) return this.documents
      return this.documents.filter(doc => String(doc && doc.name || '').toLowerCase().includes(q))
    }
  },
  methods: {
    isActive(doc) {
      return this.activeId != null && String(doc.workbookId) === String(this.activeId)
    },
    formatTime(value) {
      if (!value) return ''
      let d
      if (typeof value === 'string' || typeof value === 'number') {
        d = new Date(value)
      } else {
        d = value
      }
      if (!d || isNaN(d.getTime())) return ''
      const y = d.getFullYear()
      const m = String(d.getMonth() + 1).padStart(2, '0')
      const day = String(d.getDate()).padStart(2, '0')
      const h = String(d.getHours()).padStart(2, '0')
      const min = String(d.getMinutes()).padStart(2, '0')
      return y + '-' + m + '-' + day + ' ' + h + ':' + min
    }
  }
}
</script>

<style lang="scss" scoped>
.doc-sidebar {
  width: 240px;
  min-width: 0;
  max-width: 28%;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  border: 1px solid #e5e7eb;
  border-radius: 10px;
  background: #ffffff;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.04);
  overflow: hidden;

  &__header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 10px 12px;
    border-bottom: 1px solid #f1f5f9;
    background: #ffffff;
  }

  &__title {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 13px;
    font-weight: 600;
    color: #111827;

    i {
      color: #2563eb;
      font-size: 15px;
    }
  }

  &__count {
    padding: 0 6px;
    border-radius: 999px;
    background: #f3f4f6;
    color: #6b7280;
    font-size: 11px;
    font-weight: 500;
    line-height: 18px;
  }

  &__header-actions {
    display: inline-flex;
    align-items: center;
    gap: 2px;
  }

  &__icon-btn {
    padding: 4px !important;
    color: #6b7280;
    border-radius: 6px;

    &:hover {
      color: #2563eb;
      background: #eff6ff;
    }
  }

  &__search {
    padding: 8px 10px 4px;
  }

  &__body {
    flex: 1;
    overflow-y: auto;
    padding: 6px 8px 10px;
  }

  &__empty {
    padding: 36px 12px;
    text-align: center;
    color: #9ca3af;
    font-size: 12px;

    i {
      font-size: 26px;
      color: #d1d5db;
    }

    p {
      margin: 6px 0 0;
    }
  }
}

.doc-item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 9px 10px;
  margin-bottom: 4px;
  border-radius: 8px;
  border: 1px solid transparent;
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease;

  &:hover,
  &:focus-within {
    background: #f8fafc;
    border-color: #e5e7eb;

    .doc-item__actions {
      opacity: 1;
    }
  }

  &--active {
    background: #eff6ff;
    border-color: #bfdbfe;
    box-shadow: inset 3px 0 0 #2563eb;

    .doc-item__name {
      color: #1d4ed8;
      font-weight: 600;
    }
  }

  &__main {
    flex: 1;
    min-width: 0;
    padding: 0;
    border: 0;
    background: transparent;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  &__name {
    display: block;
    font-size: 13px;
    color: #1f2937;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    margin-bottom: 5px;
  }

  &__meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }

  &__badge {
    padding: 0 6px;
    border-radius: 4px;
    font-size: 10px;
    line-height: 16px;
    font-weight: 500;

    &--imported {
      background: #fef3c7;
      color: #b45309;
    }

    &--created {
      background: #dcfce7;
      color: #15803d;
    }
  }

  &__time {
    min-width: 0;
    font-size: 11px;
    color: #9ca3af;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  &__actions {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    opacity: 0;
    transition: opacity 0.15s ease;
  }

  &__del {
    padding: 3px !important;
    color: #ef4444;
  }

  &__rename {
    padding: 3px !important;
    color: #2563eb;
  }
}

@media (hover: none) {
  .doc-item__actions {
    opacity: 1;
  }
}

@media (max-width: 640px) {
  .doc-sidebar {
    width: 100%;
    max-width: none;
    max-height: 180px;
  }
}
</style>
