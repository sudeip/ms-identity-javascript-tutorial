/**
 * @jest-environment jsdom
 */

const request = require('supertest');
const path = require('path');
const fs = require('fs');
const { TextDecoder, TextEncoder } = require('util');

Object.assign(global, { TextDecoder, TextEncoder });
const app = require('./server.js');

jest.dontMock('fs');

const html = fs.readFileSync(path.resolve(__dirname, './public/index.html'), 'utf8');

describe('Sanitize index page', () => {
    beforeAll(async() => {
        global.document.documentElement.innerHTML = html.toString();
    });

    it('should NOT load msal-browser — a spoke app never talks to Entra ID directly', () => {
        expect(document.getElementById('load-msal')).toBeNull();
    });
});

describe('Sanitize spoke configuration', () => {
    it('should send the page no Entra ID configuration', async () => {
        const { text } = await request(app).get('/config.js').expect(200);
        expect(text).toContain('"hub"');
        expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-|entra|clientId|secret/i);
    });
});

describe('Ensure pages served', () => {

    beforeAll(() => {
        process.env.NODE_ENV = 'test';
    });

    it('should get index page', async () => {
        const res = await request(app)
            .get('/');

        const data = await fs.promises.readFile(path.join(__dirname, './public/index.html'), 'utf8');
        expect(res.statusCode).toEqual(200);
        expect(res.text).toEqual(data);
    });
});
