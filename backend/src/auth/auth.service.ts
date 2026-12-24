import { createHash, randomBytes, randomUUID } from 'crypto';
const digest = (token: string) => createHash('sha256').update(token).digest('hex');
import {
  Injectable,
  UnauthorizedException,
  BadRequestException,
  ConflictException,
  NotFoundException,
  Logger,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcrypt';
import * as nodemailer from 'nodemailer';
import { UsersService } from '../users/users.service';
import { PrismaService } from '../prisma/prisma.service';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly usersService: UsersService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly prisma: PrismaService,
  ) {}

  async register(dto: RegisterDto) {
    const existingUser = await this.usersService.findByEmail(dto.email);
    if (existingUser) {
      throw new ConflictException('Email already registered');
    }

    const hashedPassword = await bcrypt.hash(dto.password, 12);
    const user = await this.usersService.create({
      ...dto,
      password: hashedPassword,
    });

    // Create default workspace for new user
    await this.prisma.workspace.create({
      data: {
        name: 'My Workspace',
        slug: `workspace-${user.id.substring(0, 8)}`,
        isDefault: true,
        ownerId: user.id,
        members: {
          create: {
            userId: user.id,
            role: 'OWNER',
          },
        },
      },
    });

    const tokens = await this.generateTokens(user.id, user.email, user.role);
    await this.updateRefreshToken(user.id, tokens.refreshToken, user.password);

    this.logger.log(`New user registered: ${user.email}`);

    return {
      user: this.sanitizeUser(user),
      ...tokens,
    };
  }

  async login(dto: LoginDto) {
    const user = await this.usersService.findByEmail(dto.email);
    if (!user) {
      throw new UnauthorizedException('Invalid credentials');
    }

    if (!user.isActive) {
      throw new UnauthorizedException('Account is deactivated');
    }

    const isPasswordValid = await bcrypt.compare(dto.password, user.password);
    if (!isPasswordValid) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const tokens = await this.generateTokens(user.id, user.email, user.role);
    await this.updateRefreshToken(user.id, tokens.refreshToken, user.password);

    // Update last login
    await this.prisma.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
    });

    this.logger.log(`User logged in: ${user.email}`);

    return {
      user: this.sanitizeUser(user),
      ...tokens,
    };
  }

  async refreshTokens(userId: string, refreshToken: string) {
    try {
      const claims = await this.jwtService.verifyAsync(refreshToken, {
        secret: this.configService.get('JWT_REFRESH_SECRET'),
        algorithms: ['HS256'],
      });
      if (claims.sub !== userId || claims.kind !== 'refresh') throw new Error();
    } catch {
      throw new UnauthorizedException('Access denied');
    }
    const user = await this.usersService.findById(userId);
    if (!user?.isActive || user.refreshToken !== digest(refreshToken)) throw new UnauthorizedException();
    const tokens = await this.generateTokens(user.id, user.email, user.role);
    const result = await this.prisma.user.updateMany({
      where: { id: userId, isActive: true, refreshToken: digest(refreshToken) },
      data: { refreshToken: digest(tokens.refreshToken) },
    });
    if (result.count !== 1) throw new UnauthorizedException();
    return tokens;
  }

  async logout(userId: string) {
    await this.prisma.user.update({
      where: { id: userId },
      data: { refreshToken: null },
    });
  }

  async validateUser(email: string, password: string) {
    const user = await this.usersService.findByEmail(email);
    if (!user) return null;

    const isPasswordValid = await bcrypt.compare(password, user.password);
    if (!isPasswordValid) return null;

    return user;
  }

  private async generateTokens(userId: string, email: string, role: string) {
    const payload = { sub: userId, email, role };

    const refreshToken = await this.jwtService.signAsync(
      { ...payload, kind: 'refresh', jti: randomUUID() },
      {
        secret: this.configService.get('JWT_REFRESH_SECRET'),
        expiresIn: this.configService.get('JWT_REFRESH_EXPIRES_IN', '7d'),
      },
    );
    const accessToken = await this.jwtService.signAsync(
      { ...payload, kind: 'access', sid: digest(refreshToken) },
      {
        secret: this.configService.get('JWT_SECRET'),
        expiresIn: this.configService.get('JWT_EXPIRES_IN', '15m'),
      },
    );

    return { accessToken, refreshToken };
  }

  private async updateRefreshToken(userId: string, refreshToken: string, password: string) {
    const hashedRefreshToken = digest(refreshToken);
    await this.prisma.user.update({
      where: { id: userId, password, isActive: true },
      data: { refreshToken: hashedRefreshToken },
    });
  }

  private sanitizeUser(user: any) {
    const { password, refreshToken, resetToken, resetTokenExpires, ...sanitized } = user;
    return sanitized;
  }

  async forgotPassword(email: string) {
    const user = await this.usersService.findByEmail(email);
    const response = { message: 'If the account is eligible, check your email for reset instructions.' };
    if (!user?.isActive) return response;
    const token = randomBytes(32).toString('hex');
    const expires = new Date(Date.now() + 3600000); // 1 hour expiration

    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        resetToken: digest(token),
        resetTokenExpires: expires,
      },
    });

    const frontendUrl = this.configService.get('FRONTEND_URL', 'http://localhost:3000');
    const resetLink = `${frontendUrl}/reset-password?token=${token}`;

    // Dynamic Nodemailer setup
    const smtpHost = this.configService.get('SMTP_HOST');
    const smtpPort = Number(this.configService.get('SMTP_PORT', '587'));
    const smtpUser = this.configService.get('SMTP_USER');
    const smtpPassword = this.configService.get('SMTP_PASS') || this.configService.get('SMTP_PASSWORD');
    const smtpFrom = this.configService.get('SMTP_FROM', 'no-reply@knowledgeai.com');

    if (smtpHost && smtpUser && smtpPassword) {
      try {
        const isSecure = smtpPort === 465;
        this.logger.log(`Creating SMTP transporter for ${smtpHost}:${smtpPort} (Secure: ${isSecure})`);

        const transporter = nodemailer.createTransport({
          host: smtpHost,
          port: smtpPort,
          requireTLS: !isSecure,
          secure: isSecure, // true for 465, false for other ports
          auth: {
            user: smtpUser,
            pass: smtpPassword,
          },
          tls: {
            rejectUnauthorized: true,
          },
          connectionTimeout: 5000,
          greetingTimeout: 5000,
          socketTimeout: 5000,
        });

        const mailOptions = {
          from: smtpFrom,
          to: email,
          subject: 'Reset Your Password - KnowledgeAI',
          html: `
            <div style="font-family: sans-serif; max-width: 500px; margin: 0 auto; padding: 20px; border: 1px solid #e5e7eb; rounded: 12px;">
              <h2 style="color: #4f46e5; margin-bottom: 10px;">KnowledgeAI</h2>
              <p style="font-size: 16px; color: #1f2937;">Hello,</p>
              <p style="font-size: 14px; color: #4b5563; line-height: 1.5;">
                We received a request to reset your password. Click the button below to choose a new password:
              </p>
              <div style="margin: 20px 0; text-align: center;">
                <a href="${resetLink}" style="background-color: #4f46e5; color: white; padding: 10px 20px; text-decoration: none; border-radius: 6px; font-weight: 500; font-size: 14px; display: inline-block;">Reset Password</a>
              </div>
              <p style="font-size: 12px; color: #9ca3af; margin-top: 20px;">
                This link will expire in 1 hour. If you did not request a password reset, please ignore this email.
              </p>
            </div>
          `,
        };

        // Send asynchronously again so Render doesn't hang the API response if the SMTP connection is blocked
        transporter
          .sendMail(mailOptions)
          .catch(() => this.logger.error('Password reset delivery failed'));
      } catch {
        this.logger.error('SMTP initialization failed');
      }
    } else {
      this.logger.warn('SMTP configuration is missing. Password reset email skipped.');
    }

    return response;
  }

  async resetPassword({ token, password }: { token: string; password: string }) {
    const resetToken = digest(token);
    const invalid = new BadRequestException('Reset token is invalid or has expired');
    const user = await this.prisma.user.findFirst({
      where: { resetToken, isActive: true, resetTokenExpires: { gt: new Date() } },
      select: { id: true },
    });
    if (!user) throw invalid;
    const hashed = await bcrypt.hash(password, 12);
    const result = await this.prisma.user.updateMany({
      where: { id: user.id, resetToken, isActive: true, resetTokenExpires: { gt: new Date() } },
      data: { password: hashed, refreshToken: null, resetToken: null, resetTokenExpires: null },
    });
    if (result.count !== 1) throw invalid;
    return { message: 'Password has been reset successfully' };
  }
}
