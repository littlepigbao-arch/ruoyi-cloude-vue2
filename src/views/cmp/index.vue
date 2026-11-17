<template>
  <div class="cmp-workbench">
    <el-alert
      title="开发代理模式：正式网关未验证"
      type="warning"
      :closable="false"
      show-icon
      class="cmp-banner"
    />

    <el-card shadow="never" class="cmp-upload-card">
      <div slot="header" class="cmp-card-header">
        <span>上传 PDF 文档</span>
      </div>
      <el-upload
        ref="upload"
        :auto-upload="false"
        :limit="1"
        accept=".pdf"
        :file-list="fileList"
        :on-change="onFileChange"
        :on-remove="onFileRemove"
        :http-request="doUpload"
      >
        <el-button slot="trigger" size="small" type="primary" plain :disabled="uploading">选择 PDF</el-button>
        <el-button
          size="small"
          type="success"
          style="margin-left: 10px"
          :disabled="!selectedFile || uploading"
          @click="submitUpload"
        >提交</el-button>
        <div slot="tip" class="el-upload__tip">仅支持 .pdf，单文件不超过 {{ maxUploadMb }}MB；同一文件重复提交会被禁用阻止。</div>
      </el-upload>
      <el-progress v-if="uploading || uploadProgress > 0" :percentage="uploadProgress" class="cmp-progress" />
      <el-alert v-if="uploadError" :title="uploadError" type="error" :closable="false" show-icon class="cmp-inline-error" />
      <el-alert
        v-if="lastUploaded"
        type="success"
        :closable="false"
        show-icon
        class="cmp-inline-ok"
      >
        <span slot="title">
          上传成功：{{ lastUploaded.displayName || lastUploaded.documentId }}
          <el-button type="text" @click="openDetail(lastUploaded.documentId)">打开详情</el-button>
        </span>
      </el-alert>
    </el-card>

    <el-card shadow="never">
      <div slot="header" class="cmp-card-header">
        <span>文档列表</span>
        <el-button size="mini" :disabled="loading" @click="loadDocuments">刷新</el-button>
      </div>
      <el-alert v-if="listError" :title="listError" type="error" :closable="false" show-icon class="cmp-inline-error" />
      <el-table v-loading="loading" :data="documents" size="small" border>
        <el-table-column label="名称" prop="displayName" min-width="180" show-overflow-tooltip />
        <el-table-column label="documentId" prop="documentId" min-width="180" show-overflow-tooltip />
        <el-table-column label="大小" width="100">
          <template slot-scope="scope">{{ formatBytes(scope.row.sizeBytes) }}</template>
        </el-table-column>
        <el-table-column label="sha256" min-width="160">
          <template slot-scope="scope">{{ truncateSha(scope.row.sha256) }}</template>
        </el-table-column>
        <el-table-column label="上传时间" width="170">
          <template slot-scope="scope">{{ formatTime(scope.row.createdAt) }}</template>
        </el-table-column>
        <el-table-column label="状态" width="100">
          <template slot-scope="scope">
            <el-tag v-if="scope.row.uploadStatus === 'STORED'" type="success" size="mini">已存储</el-tag>
            <el-tag v-else-if="scope.row.uploadStatus === 'FAILED'" type="danger" size="mini">失败</el-tag>
            <el-tag v-else type="info" size="mini">{{ scope.row.uploadStatus || '-' }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="100" fixed="right">
          <template slot-scope="scope">
            <el-button type="text" size="mini" @click="openDetail(scope.row.documentId)">打开详情</el-button>
          </template>
        </el-table-column>
      </el-table>
      <el-pagination
        class="cmp-pagination"
        background
        layout="total, prev, pager, next"
        :total="total"
        :page-size="pageSize"
        :current-page="pageNum"
        @current-change="onPageChange"
      />
    </el-card>
  </div>
</template>

<script>
import cmpApi from '@/api/cmp/request'
import { truncateSha, formatBytes } from '@/api/cmp/state'

const MAX_UPLOAD_BYTES = 50 * 1024 * 1024

export default {
  name: 'CmpWorkbench',
  data() {
    return {
      documents: [],
      total: 0,
      pageNum: 1,
      pageSize: 20,
      loading: false,
      listError: '',
      fileList: [],
      selectedFile: null,
      uploading: false,
      uploadProgress: 0,
      uploadError: '',
      lastUploaded: null
    }
  },
  computed: {
    maxUploadMb() {
      return Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)
    }
  },
  created() {
    this.loadDocuments()
  },
  methods: {
    truncateSha,
    formatBytes,
    async loadDocuments() {
      this.loading = true
      this.listError = ''
      try {
        const res = await cmpApi.listDocuments({ pageNum: this.pageNum, pageSize: this.pageSize })
        if (res.ok) {
          this.documents = (res.data && res.data.rows) || []
          this.total = (res.data && res.data.total) || 0
        } else {
          this.documents = []
          this.listError = '[' + res.kind + '] ' + res.message
        }
      } catch (e) {
        this.listError = '列表加载异常：' + e.message
      } finally {
        this.loading = false
      }
    },
    onPageChange(page) {
      this.pageNum = page
      this.loadDocuments()
    },
    onFileChange(file, fileList) {
      this.uploadError = ''
      this.lastUploaded = null
      const raw = file.raw
      if (!raw) {
        this.selectedFile = null
        this.fileList = []
        return
      }
      const name = (raw.name || file.name || '').toLowerCase()
      if (!name.endsWith('.pdf')) {
        this.uploadError = '仅支持 .pdf 文件'
        this.selectedFile = null
        this.fileList = []
        return
      }
      if (raw.size > MAX_UPLOAD_BYTES) {
        this.uploadError = '文件超过 ' + this.maxUploadMb + 'MB 上限'
        this.selectedFile = null
        this.fileList = []
        return
      }
      this.selectedFile = raw
      this.fileList = fileList.slice(-1)
    },
    onFileRemove() {
      this.selectedFile = null
      this.fileList = []
    },
    submitUpload() {
      // 双击/重复点击防护：上传中禁用 + 入口再校验一次
      if (!this.selectedFile || this.uploading) return
      this.$refs.upload.submit()
    },
    async doUpload(options) {
      if (this.uploading) return
      this.uploading = true
      this.uploadProgress = 0
      this.uploadError = ''
      const file = options.file
      try {
        const res = await cmpApi.uploadDocument(file, file && file.name, (progress) => {
          if (progress && progress.total > 0) {
            this.uploadProgress = Math.min(99, Math.round((progress.loaded / progress.total) * 100))
          }
        })
        if (res.ok) {
          this.uploadProgress = 100
          this.lastUploaded = res.data || {}
          this.selectedFile = null
          this.fileList = []
          this.loadDocuments()
        } else {
          this.uploadError = '[' + res.kind + '] ' + res.message
        }
      } catch (e) {
        this.uploadError = '上传异常：' + e.message
      } finally {
        this.uploading = false
      }
    },
    openDetail(documentId) {
      this.$router.push('/cmp/documents/' + documentId)
    },
    formatTime(value) {
      if (!value) return '-'
      const d = new Date(value)
      if (isNaN(d.getTime())) return String(value)
      return d.toLocaleString()
    }
  }
}
</script>

<style scoped>
.cmp-workbench { padding: 16px; }
.cmp-banner { margin-bottom: 12px; }
.cmp-upload-card { margin-bottom: 12px; }
.cmp-card-header { display: flex; justify-content: space-between; align-items: center; }
.cmp-progress { margin-top: 8px; max-width: 480px; }
.cmp-inline-error { margin-top: 8px; }
.cmp-inline-ok { margin-top: 8px; }
.cmp-pagination { margin-top: 12px; text-align: right; }
</style>
