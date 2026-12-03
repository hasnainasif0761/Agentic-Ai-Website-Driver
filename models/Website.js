const mongoose = require('mongoose');

const RevisionSchema = new mongoose.Schema(
    {
        version: { type: Number, required: true },
        title: { type: String, default: '' },
        prompt: { type: String, default: '' },
        htmlContent: { type: String, default: '' },
        savedAt: { type: Date, default: Date.now }
    },
    { _id: false }
);

const WebsiteSchema = new mongoose.Schema(
    {
        userId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'User',
            required: true,
            index: true
        },
        agentId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'AgentSetup',
            default: null
        },
        slug: {
            type: String,
            required: true,
            unique: true,
            index: true
        },
        title: {
            type: String,
            required: true,
            trim: true
        },
        planType: {
            type: String,
            enum: ['free', 'basic', 'silver', 'golden', 'enterprise'],
            default: 'basic'
        },
        prompt: {
            type: String,
            required: true
        },
        images: [
            {
                url: { type: String, required: true },
                filename: { type: String, default: '' },
                sizeBytes: { type: Number, default: 0 },
                mimeType: { type: String, default: '' }
            }
        ],
        widgetScriptUrl: {
            type: String,
            default: ''
        },
        htmlContent: {
            type: String,
            required: true
        },
        liveUrl: {
            type: String,
            required: true
        },
        status: {
            type: String,
            enum: ['published', 'draft', 'archived'],
            default: 'published'
        },
        version: {
            type: Number,
            default: 1
        },
        revisions: {
            type: [RevisionSchema],
            default: []
        },
        rootSlug: { type: String, default: '' },
        isActiveLive: { type: Boolean, default: true }
    },
    { timestamps: true }
);

module.exports = mongoose.model('Website', WebsiteSchema);

