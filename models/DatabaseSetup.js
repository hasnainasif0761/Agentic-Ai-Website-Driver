const mongoose = require('mongoose');

const DatabaseSetupSchema = new mongoose.Schema({
    userId: {
        type: mongoose.Schema.Types.ObjectId,
        required: true,
        ref: 'User'
    },
    dbName: { type: String, required: true },
    host: { type: String, required: true },
    user: { type: String, required: true },
    sourceType: { type: String, default: 'mysql' },
    sourceUrl: { type: String, default: '' },
    sheetId: { type: String, default: null },
    lastSyncedAt: { type: Date, default: Date.now },
    tables: [
        {
            tableName: { type: String, required: true },
            tableRole: { type: String, default: '' },
            columns: [String],
            selectedColumns: { type: [String], default: undefined },
            isSelected: { type: Boolean, default: true },
            rowsData: [mongoose.Schema.Types.Mixed]
        }
    ],
    totalTablesCount: { type: Number, default: 0 },
    status: { type: String, default: 'Synced' },
    createdAt: { type: Date, default: Date.now }
});

module.exports = mongoose.model('DatabaseSetup', DatabaseSetupSchema);